// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package gateway

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authenticationv1 "k8s.io/api/authentication/v1"
	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"

	"freelens-rows/podrows"

	"freelens-server/internal/auth"
	"freelens-server/internal/timeline"
)

type pki struct {
	ca     *x509.Certificate
	caKey  *ecdsa.PrivateKey
	caPEM  []byte
	serial int64
}

func newPKI(t *testing.T) *pki {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test-ca"}, IsCA: true, BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageCertSign, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	ca, _ := x509.ParseCertificate(der)
	return &pki{ca: ca, caKey: key, caPEM: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), serial: 1}
}

func (p *pki) issue(t *testing.T, subject pkix.Name, server bool) (certPEM, keyPEM []byte) {
	p.serial++
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(p.serial), Subject: subject, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	if server {
		tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		tmpl.IPAddresses = []net.IP{net.ParseIP("127.0.0.1")}
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, p.ca, &key.PublicKey, p.caKey)
	if err != nil {
		t.Fatal(err)
	}
	kb, _ := x509.MarshalECPrivateKey(key)
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb})
}

// seen is what the fake API server received.
type seen struct {
	mu       sync.Mutex
	requests []*http.Request
	// readyzDown makes the fake API server answer /readyz with a 500.
	readyzDown atomic.Bool
}

func (s *seen) last() *http.Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.requests) == 0 {
		return nil
	}
	return s.requests[len(s.requests)-1]
}

// apiServer is a fake API server: it records each request, answers upgrades with a line echo, and
// answers everything else with a small JSON body.
func apiServer(t *testing.T) (*httptest.Server, *seen) {
	got := &seen{}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/readyz" {
			if got.readyzDown.Load() {
				http.Error(w, "etcd failed", http.StatusInternalServerError)
				return
			}
			_, _ = w.Write([]byte("ok"))
			return
		}
		got.mu.Lock()
		got.requests = append(got.requests, r.Clone(r.Context()))
		got.mu.Unlock()
		if r.Header.Get("Upgrade") != "" {
			conn, rw, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.Close()
			_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: " + r.Header.Get("Upgrade") + "\r\n\r\n")
			_ = rw.Flush()
			line, _ := rw.ReadString('\n')
			_, _ = rw.WriteString("echo " + line)
			_ = rw.Flush()
			return
		}
		if r.URL.Query().Get("watch") == "true" {
			// A watch that sends one event and then stays open until the client goes.
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"type":"ADDED"}` + "\n"))
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"kind":"Status"}`))
	}))
	t.Cleanup(srv.Close)
	return srv, got
}

// testAuthTTL is how long the gateways of the tests keep token reviews.
var testAuthTTL = time.Minute

type harness struct {
	gw      *Gateway
	server  *httptest.Server
	pki     *pki
	api     *seen
	newConn atomic.Int32
}

func newHarness(t *testing.T, cfg Config, client *fake.Clientset, rows *Rows, tl *TimelineSource) *harness {
	t.Helper()
	upstream, api := apiServer(t)
	caDER := upstream.Certificate().Raw
	cfg.Upstream = &rest.Config{
		Host: upstream.URL, BearerToken: "gateway-token",
		TLSClientConfig: rest.TLSClientConfig{CAData: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})},
	}
	if client == nil {
		client = fake.NewClientset()
	}
	p := newPKI(t)
	dir := t.TempDir()
	certPEM, keyPEM := p.issue(t, pkix.Name{CommonName: "gateway"}, true)
	write := func(name string, b []byte) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	certFile, keyFile, caFile := write("tls.crt", certPEM), write("tls.key", keyPEM), write("ca.crt", p.caPEM)
	authn := auth.NewAuthenticator(client, nil, testAuthTTL, cfg.ClientCertificates)
	authz := auth.NewAuthorizer(client, time.Minute, 4)
	gw, err := New(cfg, authn, authz, rows, tl)
	if err != nil {
		t.Fatal(err)
	}
	clientCA := ""
	if cfg.ClientCertificates {
		clientCA = caFile
	}
	tlsConfig, err := TLSConfig(certFile, keyFile, clientCA)
	if err != nil {
		t.Fatal(err)
	}
	// httptest puts its own certificate in Certificates, which a handshake without SNI would use.
	served, _ := tlsConfig.GetCertificate(nil)
	tlsConfig.Certificates = []tls.Certificate{*served}
	h := &harness{gw: gw, pki: p, api: api}
	srv := httptest.NewUnstartedServer(gw.Handler())
	srv.TLS = tlsConfig
	srv.EnableHTTP2 = true
	srv.Config.ConnContext = gw.ConnContext
	srv.Config.ConnState = func(c net.Conn, s http.ConnState) {
		if s == http.StateNew {
			h.newConn.Add(1)
		}
	}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	h.server = srv
	return h
}

// client trusts the gateway's CA, presents cert when given, and speaks HTTP/2 unless http1.
func (h *harness) client(t *testing.T, cert *tls.Certificate, http1 bool) *http.Client {
	pool := x509.NewCertPool()
	pool.AddCert(h.pki.ca)
	cfg := &tls.Config{RootCAs: pool}
	if cert != nil {
		cfg.Certificates = []tls.Certificate{*cert}
	}
	tr := &http.Transport{TLSClientConfig: cfg, ForceAttemptHTTP2: !http1}
	if http1 {
		tr.TLSNextProto = map[string]func(string, *tls.Conn) http.RoundTripper{}
	}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr}
}

func (h *harness) userCert(t *testing.T, cn string, groups ...string) *tls.Certificate {
	certPEM, keyPEM := h.pki.issue(t, pkix.Name{CommonName: cn, Organization: groups}, false)
	c, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatal(err)
	}
	return &c
}

func get(t *testing.T, c *http.Client, url string, header map[string]string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, url, nil)
	for k, v := range header {
		req.Header.Set(k, v)
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	return resp
}

func TestATokenGoesThroughUnchanged(t *testing.T) {
	h := newHarness(t, Config{ClientCertificates: true}, nil, nil, nil)
	resp := get(t, h.client(t, nil, false), h.server.URL+"/api/v1/namespaces", map[string]string{"Authorization": "Bearer user-token"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	r := h.api.last()
	if r.Header.Get("Authorization") != "Bearer user-token" || r.Header.Get("Impersonate-User") != "" {
		t.Fatalf("upstream got %v", r.Header)
	}
}

func TestAClientCertificateIsImpersonatedWithTheGatewaysCredentials(t *testing.T) {
	h := newHarness(t, Config{ClientCertificates: true}, nil, nil, nil)
	c := h.client(t, h.userCert(t, "kubernetes-admin", "kubeadm:cluster-admins"), false)
	get(t, c, h.server.URL+"/api/v1/pods", map[string]string{"Authorization": "Bearer ignored"})
	r := h.api.last()
	if r.Header.Get("Authorization") != "Bearer gateway-token" || r.Header.Get("Impersonate-User") != "kubernetes-admin" ||
		strings.Join(r.Header.Values("Impersonate-Group"), ",") != "kubeadm:cluster-admins" {
		t.Fatalf("upstream got %v", r.Header)
	}

	before := len(h.api.requests)
	resp := get(t, c, h.server.URL+"/api/v1/pods", map[string]string{"Impersonate-User": "someone-else"})
	if resp.StatusCode != http.StatusForbidden || len(h.api.requests) != before {
		t.Fatalf("a certificate user chose whom to impersonate: status %d", resp.StatusCode)
	}
}

func TestACertificateIsNotTrustedWhenTheModeIsOff(t *testing.T) {
	h := newHarness(t, Config{}, nil, nil, nil)
	get(t, h.client(t, nil, false), h.server.URL+"/api/v1/pods", nil)
	if r := h.api.last(); r.Header.Get("Impersonate-User") != "" || r.Header.Get("Authorization") != "" {
		t.Fatalf("upstream got %v", r.Header)
	}
}

func TestAWatchEndsByTheTimeItsConnectionReachesItsAge(t *testing.T) {
	h := newHarness(t, Config{MaxConnectionAge: 10 * time.Minute}, nil, nil, nil)
	get(t, h.client(t, nil, false), h.server.URL+"/api/v1/pods?watch=1&timeoutSeconds=3600", nil)
	n, _ := strconv.Atoi(h.api.last().URL.Query().Get("timeoutSeconds"))
	if n < 500 || n > 660 {
		t.Fatalf("timeoutSeconds %d, want about 600", n)
	}
	get(t, h.client(t, nil, false), h.server.URL+"/api/v1/pods?watch=1&timeoutSeconds=60", nil)
	if got := h.api.last().URL.Query().Get("timeoutSeconds"); got != "60" {
		t.Fatalf("a shorter timeout was changed to %s", got)
	}
}

func TestAConnectionPastItsAgeIsClosedSoTheClientReconnects(t *testing.T) {
	for _, http1 := range []bool{true, false} {
		h := newHarness(t, Config{MaxConnectionAge: 100 * time.Millisecond}, nil, nil, nil)
		c := h.client(t, nil, http1)
		get(t, c, h.server.URL+"/version", nil)
		time.Sleep(200 * time.Millisecond)
		resp := get(t, c, h.server.URL+"/version", nil)
		if http1 && !resp.Close {
			t.Fatal("HTTP/1.1: the response past the age does not close the connection")
		}
		if !http1 && resp.ProtoMajor != 2 {
			t.Fatalf("expected HTTP/2, got %s", resp.Proto)
		}
		time.Sleep(50 * time.Millisecond)
		get(t, c, h.server.URL+"/version", nil)
		if n := h.newConn.Load(); n != 2 {
			t.Fatalf("http1=%v: want the client on a second connection, it opened %d", http1, n)
		}
	}
}

func TestAnUpgradeIsCarriedOverHTTP1(t *testing.T) {
	h := newHarness(t, Config{ClientCertificates: true}, nil, nil, nil)
	pool := x509.NewCertPool()
	pool.AddCert(h.pki.ca)
	conn, err := tls.Dial("tcp", h.server.Listener.Addr().String(), &tls.Config{RootCAs: pool, NextProtos: []string{"http/1.1"}, Certificates: []tls.Certificate{*h.userCert(t, "alice")}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, _ = io.WriteString(conn, "POST /api/v1/namespaces/n/pods/p/exec?command=sh HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: SPDY/3.1\r\n\r\n")
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade: %v %v", resp, err)
	}
	_, _ = io.WriteString(conn, "ping\n")
	line, _ := br.ReadString('\n')
	if line != "echo ping\n" {
		t.Fatalf("got %q through the upgraded connection", line)
	}
	if h.api.last().Header.Get("Impersonate-User") != "alice" {
		t.Fatal("the upgrade was not made as the certificate's user")
	}
}

// fakeCluster answers TokenReviews for "<name>-token" as user <name>, and SubjectAccessReviews from
// allow: user → "verb resource namespace" allowed ("" namespace for everywhere).
func fakeCluster(allow map[string][]string) *fake.Clientset {
	c := fake.NewClientset()
	c.PrependReactor("create", "tokenreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		tr := a.(k8stesting.CreateAction).GetObject().(*authenticationv1.TokenReview)
		if name, ok := strings.CutSuffix(tr.Spec.Token, "-token"); ok {
			tr.Status = authenticationv1.TokenReviewStatus{Authenticated: true, User: authenticationv1.UserInfo{Username: name}}
		}
		return true, tr, nil
	})
	c.PrependReactor("create", "subjectaccessreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		sar := a.(k8stesting.CreateAction).GetObject().(*authorizationv1.SubjectAccessReview)
		ra := sar.Spec.ResourceAttributes
		for _, rule := range allow[sar.Spec.User] {
			if rule == ra.Verb+" "+ra.Resource+" "+ra.Namespace {
				sar.Status.Allowed = true
			}
		}
		return true, sar, nil
	})
	return c
}

func rowsWith(pods ...*corev1.Pod) *Rows {
	r := &Rows{stream: podrows.NewStream(), synced: make(chan struct{}), recheck: time.Hour}
	for _, p := range pods {
		r.stream.Upsert(p)
	}
	r.stream.Flush()
	close(r.synced)
	return r
}

// withNamespaces makes the rows know the cluster's namespaces, as the namespace informer does once it
// has synced: some of them have no pods.
func withNamespaces(r *Rows, names ...string) *Rows {
	r.namespaces = func() ([]string, bool) { return names, true }
	return r
}

func podIn(ns, name string) *corev1.Pod {
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name, UID: types.UID("uid-" + ns + name)}}
}

func TestSharedRowsShowEachUserOnlyItsNamespaces(t *testing.T) {
	cluster := fakeCluster(map[string][]string{
		"admin":  {"list pods "},
		"viewer": {"list pods team-a"},
	})
	h := newHarness(t, Config{}, cluster, rowsWith(podIn("team-a", "one"), podIn("team-b", "two"), podIn("team-b", "three")), nil)
	c := h.client(t, nil, false)
	count := func(token string) (int, *http.Response) {
		req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/rows", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var snapshot struct {
			Rows []json.RawMessage `json:"rows"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&snapshot)
		return len(snapshot.Rows), resp
	}
	if n, resp := count("admin-token"); n != 3 || resp.Header.Get(podrows.EpochHeader) == "" {
		t.Fatalf("admin: %d rows, epoch %q", n, resp.Header.Get(podrows.EpochHeader))
	}
	if n, _ := count("viewer-token"); n != 1 {
		t.Fatalf("viewer: %d rows, want 1", n)
	}
	if _, resp := count("nobody-token"); resp.StatusCode != http.StatusNotImplemented {
		t.Fatalf("a user without access: %d, want 501", resp.StatusCode)
	}
	if _, resp := count("garbage"); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("an unknown token: %d, want 401", resp.StatusCode)
	}
}

func TestTheTimelineShowsOnlyEntriesAboutWhatTheUserMayList(t *testing.T) {
	var gotToken atomic.Value
	recorder := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotToken.Store(r.Header.Get("Authorization"))
		entry := func(id, ns string) timeline.Record {
			return timeline.Record{
				Entry:  timeline.Entry{ID: id, Kind: timeline.KindRollout, Object: timeline.Object{Kind: "Deployment", Namespace: ns, Name: "web"}},
				Access: timeline.Access{Group: "apps", Resource: "deployments", Namespace: ns},
			}
		}
		_ = json.NewEncoder(w).Encode(timeline.Page{Records: []timeline.Record{entry("1", "team-a"), entry("2", "team-b"), entry("3", "team-a")}})
	}))
	defer recorder.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("recorder-audience-token\n"), 0o600)
	cluster := fakeCluster(map[string][]string{"viewer": {"list deployments team-a"}})
	h := newHarness(t, Config{}, cluster, nil, NewTimelineSource(recorder.URL, tokenFile))
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/timeline?namespace=&limit=10", nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	resp, err := h.client(t, nil, false).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body timeline.Response
	_ = json.NewDecoder(resp.Body).Decode(&body)
	if len(body.Entries) != 2 || body.Entries[0].ID != "1" || body.Entries[1].ID != "3" {
		t.Fatalf("entries: %+v", body.Entries)
	}
	if gotToken.Load() != "Bearer recorder-audience-token" {
		t.Fatalf("the recorder got %v", gotToken.Load())
	}
}

func TestTheTimelinePassesOnTheRecordersRetryAfter(t *testing.T) {
	recorder := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "1")
		http.Error(w, "busy", http.StatusServiceUnavailable)
	}))
	defer recorder.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("recorder-audience-token\n"), 0o600)
	cluster := fakeCluster(map[string][]string{"viewer": {"list deployments team-a"}})
	h := newHarness(t, Config{}, cluster, nil, NewTimelineSource(recorder.URL, tokenFile))
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/timeline", nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	resp, err := h.client(t, nil, false).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("status %d, want 503", resp.StatusCode)
	}
	if got := resp.Header.Get("Retry-After"); got != "1" {
		t.Fatalf("Retry-After %q, want 1", got)
	}
}

// timelineAnswer asks the gateway, as a viewer of team-a, for a timeline of a recorder that holds
// `held` entries about team-a in one page.
func timelineAnswer(t *testing.T, held int, limit string) timeline.Response {
	t.Helper()
	recorder := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		records := make([]timeline.Record, 0, held)
		for i := range held {
			records = append(records, timeline.Record{
				Entry:  timeline.Entry{ID: strconv.Itoa(i), Kind: timeline.KindRollout, Object: timeline.Object{Kind: "Deployment", Namespace: "team-a", Name: "web"}},
				Access: timeline.Access{Group: "apps", Resource: "deployments", Namespace: "team-a"},
			})
		}
		_ = json.NewEncoder(w).Encode(timeline.Page{Records: records})
	}))
	t.Cleanup(recorder.Close)
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("recorder-audience-token\n"), 0o600)
	cluster := fakeCluster(map[string][]string{"viewer": {"list deployments team-a"}})
	h := newHarness(t, Config{}, cluster, nil, NewTimelineSource(recorder.URL, tokenFile))
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/timeline?limit="+limit, nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	resp, err := h.client(t, nil, false).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body timeline.Response
	_ = json.NewDecoder(resp.Body).Decode(&body)
	return body
}

func TestATimelineCutAtItsLimitSaysSo(t *testing.T) {
	body := timelineAnswer(t, 5, "3")
	if len(body.Entries) != 3 || !body.Truncated {
		t.Fatalf("%d entries, truncated %v; want 3 entries and truncated", len(body.Entries), body.Truncated)
	}
}

func TestATimelineThatFitsIsNotTruncated(t *testing.T) {
	for _, limit := range []string{"10", "3"} {
		body := timelineAnswer(t, 3, limit)
		if len(body.Entries) != 3 || body.Truncated {
			t.Fatalf("limit %s: %d entries, truncated %v; want 3 entries and not truncated", limit, len(body.Entries), body.Truncated)
		}
	}
}

func TestTheTimelineAcceptsTheAppsLimit(t *testing.T) {
	q, err := ParseTimelineQuery(url.Values{"limit": {"2000"}})
	if err != nil || q.Limit != 2000 {
		t.Fatalf("limit %d, %v; want 2000", q.Limit, err)
	}
	if q, _ = ParseTimelineQuery(url.Values{"limit": {"5000"}}); q.Limit != 2000 {
		t.Fatalf("limit %d, want the cap of 2000", q.Limit)
	}
}

func rowsOf(t *testing.T, h *harness, token string) (*http.Response, int) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/rows", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := h.client(t, nil, false).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var snapshot struct {
		Rows []json.RawMessage `json:"rows"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&snapshot)
	return resp, len(snapshot.Rows)
}

func TestAUserWhoseNamespaceHasNoPodsGetsAnEmptyStream(t *testing.T) {
	cluster := fakeCluster(map[string][]string{"viewer": {"list pods team-c"}})
	rows := withNamespaces(rowsWith(podIn("team-a", "one")), "team-a", "team-c")
	h := newHarness(t, Config{}, cluster, rows, nil)
	resp, n := rowsOf(t, h, "viewer-token")
	if resp.StatusCode != http.StatusOK || n != 0 {
		t.Fatalf("status %d with %d rows, want 200 with none", resp.StatusCode, n)
	}
	if resp, _ := rowsOf(t, h, "nobody-token"); resp.StatusCode != http.StatusNotImplemented {
		t.Fatalf("a user without access: %d, want 501", resp.StatusCode)
	}
}

func TestTheFirstPodOfAnEmptyNamespaceArrivesOnTheOpenStream(t *testing.T) {
	cluster := fakeCluster(map[string][]string{"viewer": {"watch pods team-c"}})
	rows := withNamespaces(rowsWith(podIn("team-a", "one")), "team-a", "team-c")
	h := newHarness(t, Config{}, cluster, rows, nil)
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/rows/watch", nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	resp, err := h.client(t, nil, false).Do(req.WithContext(ctx))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("the stream did not open: %v %v", resp, err)
	}
	defer resp.Body.Close()
	rows.stream.Upsert(podIn("team-c", "first"))
	rows.stream.Flush()
	line, err := bufio.NewReader(resp.Body).ReadString('\n')
	if err != nil || !strings.Contains(line, `"first"`) {
		t.Fatalf("batch %q, %v", line, err)
	}
}

func TestTheLastPodLeavingDoesNotEndTheStream(t *testing.T) {
	cluster := fakeCluster(map[string][]string{"viewer": {"watch pods team-a"}})
	only := podIn("team-a", "only")
	rows := withNamespaces(rowsWith(only), "team-a")
	rows.recheck = 50 * time.Millisecond
	h := newHarness(t, Config{}, cluster, rows, nil)
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/rows/watch", nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	resp, err := h.client(t, nil, false).Do(req.WithContext(ctx))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("the stream did not open: %v %v", resp, err)
	}
	defer resp.Body.Close()
	rows.stream.Remove(only)
	rows.stream.Flush()
	ended := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, resp.Body)
		close(ended)
	}()
	select {
	case <-ended:
		t.Fatal("the stream ended when the last pod of the namespace left")
	case <-time.After(500 * time.Millisecond):
	}
}

func TestTheRowsFallBackToPodNamespacesWhenNamespacesCannotBeListed(t *testing.T) {
	cluster := fakeCluster(map[string][]string{"viewer": {"list pods team-a"}})
	rows := rowsWith(podIn("team-a", "one"), podIn("team-b", "two"))
	rows.namespaces = func() ([]string, bool) { return nil, false }
	h := newHarness(t, Config{}, cluster, rows, nil)
	if resp, n := rowsOf(t, h, "viewer-token"); resp.StatusCode != http.StatusOK || n != 1 {
		t.Fatalf("status %d with %d rows, want 200 with 1", resp.StatusCode, n)
	}
}

func TestTheRowsStreamAnswersAtOnceAndCarriesBatches(t *testing.T) {
	cluster := fakeCluster(map[string][]string{"viewer": {"watch pods team-a"}})
	rows := rowsWith(podIn("team-a", "one"))
	h := newHarness(t, Config{}, cluster, rows, nil)
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/rows/watch", nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	resp, err := h.client(t, nil, false).Do(req.WithContext(ctx))
	if err != nil {
		t.Fatalf("the stream's headers did not arrive: %v", err)
	}
	defer resp.Body.Close()
	if resp.Header.Get(podrows.EpochHeader) == "" {
		t.Fatal("no epoch header")
	}
	rows.stream.Upsert(podIn("team-b", "hidden"))
	rows.stream.Upsert(podIn("team-a", "two"))
	rows.stream.Flush()
	line, err := bufio.NewReader(resp.Body).ReadString('\n')
	if err != nil || !strings.Contains(line, `"two"`) || strings.Contains(line, "hidden") {
		t.Fatalf("batch %q, %v", line, err)
	}
}

func TestDrainWaitsForAnUpgradedConnection(t *testing.T) {
	h := newHarness(t, Config{ClientCertificates: true}, nil, nil, nil)
	pool := x509.NewCertPool()
	pool.AddCert(h.pki.ca)
	conn, err := tls.Dial("tcp", h.server.Listener.Addr().String(), &tls.Config{RootCAs: pool, NextProtos: []string{"http/1.1"}, Certificates: []tls.Certificate{*h.userCert(t, "alice")}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, _ = io.WriteString(conn, "POST /api/v1/namespaces/n/pods/p/exec?command=sh HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: SPDY/3.1\r\n\r\n")
	br := bufio.NewReader(conn)
	if resp, err := http.ReadResponse(br, nil); err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade: %v %v", resp, err)
	}

	drained := make(chan struct{})
	go func() {
		h.gw.Drain(context.Background())
		close(drained)
	}()
	select {
	case <-drained:
		t.Fatal("Drain returned while an exec session was open")
	case <-time.After(300 * time.Millisecond):
	}
	if !h.gw.Draining() {
		t.Fatal("the gateway does not say it drains")
	}
	// The session goes on while the gateway drains.
	_, _ = io.WriteString(conn, "ping\n")
	if line, _ := br.ReadString('\n'); line != "echo ping\n" {
		t.Fatalf("the session was cut during the drain: %q", line)
	}
	conn.Close()
	select {
	case <-drained:
	case <-time.After(5 * time.Second):
		t.Fatal("Drain did not return once the session ended")
	}
}

func TestDrainEndsWatchesAndRowsStreams(t *testing.T) {
	cluster := fakeCluster(map[string][]string{"viewer": {"watch pods team-a"}})
	h := newHarness(t, Config{}, cluster, rowsWith(podIn("team-a", "one")), nil)
	c := h.client(t, nil, false)
	open := func(path string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, h.server.URL+path, nil)
		req.Header.Set("Authorization", "Bearer viewer-token")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		t.Cleanup(cancel)
		resp, err := c.Do(req.WithContext(ctx))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { resp.Body.Close() })
		return resp
	}
	watch := open("/api/v1/pods?watch=true")
	rows := open(Prefix + "/rows/watch")
	ends := func(resp *http.Response) <-chan error {
		done := make(chan error, 1)
		go func() {
			_, err := io.Copy(io.Discard, resp.Body)
			done <- err
		}()
		return done
	}
	watchEnded, rowsEnded := ends(watch), ends(rows)
	select {
	case <-watchEnded:
		t.Fatal("the watch ended before the drain")
	case <-time.After(200 * time.Millisecond):
	}

	h.gw.Drain(context.Background())
	for name, ended := range map[string]<-chan error{"watch": watchEnded, "rows stream": rowsEnded} {
		select {
		case <-ended:
		case <-time.After(5 * time.Second):
			t.Fatalf("the %s did not end when the gateway drained", name)
		}
	}
}

func TestARevokedTokenEndsItsRowsStream(t *testing.T) {
	defer func(old time.Duration) { testAuthTTL = old }(testAuthTTL)
	testAuthTTL = 100 * time.Millisecond
	cluster := fakeCluster(map[string][]string{"viewer": {"watch pods team-a", "list pods team-a"}})
	var revoked atomic.Bool
	cluster.PrependReactor("create", "tokenreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if !revoked.Load() {
			return false, nil, nil
		}
		tr := a.(k8stesting.CreateAction).GetObject().(*authenticationv1.TokenReview)
		tr.Status = authenticationv1.TokenReviewStatus{Authenticated: false}
		return true, tr, nil
	})
	rows := rowsWith(podIn("team-a", "one"))
	rows.recheck = 50 * time.Millisecond
	h := newHarness(t, Config{}, cluster, rows, nil)
	req, _ := http.NewRequest(http.MethodGet, h.server.URL+Prefix+"/rows/watch", nil)
	req.Header.Set("Authorization", "Bearer viewer-token")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	resp, err := h.client(t, nil, false).Do(req.WithContext(ctx))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	ended := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, resp.Body)
		close(ended)
	}()
	select {
	case <-ended:
		t.Fatal("the stream ended while the token was valid")
	case <-time.After(400 * time.Millisecond):
	}
	revoked.Store(true)
	select {
	case <-ended:
	case <-time.After(3 * time.Second):
		t.Fatal("the stream of a revoked token is still open")
	}
}

func TestTheRowsAreUnavailableWhenOff(t *testing.T) {
	h := newHarness(t, Config{}, fakeCluster(nil), nil, nil)
	for _, path := range []string{"/rows", "/rows/watch"} {
		resp := get(t, h.client(t, nil, false), h.server.URL+Prefix+path, map[string]string{"Authorization": "Bearer viewer-token"})
		if resp.StatusCode != http.StatusNotImplemented {
			t.Fatalf("%s: %d, want 501", path, resp.StatusCode)
		}
	}
}

func TestTheGatewayIsUnhealthyWhileItsAPIServerFails(t *testing.T) {
	h := newHarness(t, Config{UpstreamCheckInterval: 40 * time.Millisecond, UpstreamFailAfter: 250 * time.Millisecond}, nil, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go h.gw.RunUpstreamCheck(ctx)
	c := h.client(t, nil, false)
	health := func() (int, string) {
		resp, err := c.Get(h.server.URL + Prefix + "/healthz")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var body struct{ Status string }
		_ = json.NewDecoder(resp.Body).Decode(&body)
		return resp.StatusCode, body.Status
	}
	waitFor := func(code int, status string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			if c, s := health(); c == code && s == status {
				return
			}
			if time.Now().After(deadline) {
				c, s := health()
				t.Fatalf("healthz is %d %q, want %d %q", c, s, code, status)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	waitFor(200, "ok")

	h.api.readyzDown.Store(true)
	time.Sleep(120 * time.Millisecond)
	if code, _ := health(); code != http.StatusOK {
		t.Fatalf("healthz failed before the threshold: %d", code)
	}
	waitFor(503, "upstream-unavailable")

	h.api.readyzDown.Store(false)
	waitFor(200, "ok")
}
