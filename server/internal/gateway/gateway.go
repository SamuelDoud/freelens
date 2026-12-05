// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package gateway is the stateless part of the Freelens server: it speaks the Kubernetes API, which it
// forwards to the API server as the calling user, and serves the Freelens endpoints under
// /freelens/v1.
package gateway

import (
	"context"
	"encoding/json"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"

	"freelens-server/internal/auth"
	"freelens-server/internal/metrics"
)

// Prefix is where the Freelens endpoints live; every other path is the Kubernetes API.
const Prefix = "/freelens/v1"

type Config struct {
	// Upstream is the API server, with the gateway's own credentials.
	Upstream *rest.Config
	// ClientCertificates: a client certificate the TLS handshake verified identifies its user, whom
	// the gateway impersonates, as such a certificate cannot be passed on.
	ClientCertificates bool
	// MaxConnectionAge is how long a client connection is used before the gateway asks the client to
	// open a new one, so that the connections spread over the replicas. Each connection gets it with
	// up to a tenth more or less, so that clients that connected together do not all reconnect
	// together. Zero keeps connections.
	MaxConnectionAge time.Duration
	// ConnectionAgeGrace is the least time a watch may still run on a connection past its age.
	ConnectionAgeGrace time.Duration
	// UpstreamCheckInterval is how often the API server's readiness is asked (default 10s), and
	// UpstreamFailAfter how long it may fail before the gateway reports itself unhealthy (default 20s).
	UpstreamCheckInterval time.Duration
	UpstreamFailAfter     time.Duration
	Version               string
}

type Gateway struct {
	cfg      Config
	upstream *url.URL
	proxy    *httputil.ReverseProxy
	authn    *auth.Authenticator
	authz    *auth.Authorizer
	rows     *Rows
	timeline *TimelineSource
	ready    func() bool

	// draining is closed when the gateway starts to drain: its streams end so that clients move to
	// another replica.
	draining  chan struct{}
	drainOnce sync.Once
	leaving   atomic.Bool
	// failingSince is when the API server's readiness started to fail, in Unix nanoseconds, or 0.
	failingSince atomic.Int64
	// watches are the cancel functions of the plain watches being served, by request.
	watchMu   sync.Mutex
	watches   map[*http.Request]context.CancelFunc
	upgradedN atomic.Int64
}

type connInfo struct {
	start   time.Time
	maxAge  time.Duration
	rotated atomic.Bool
}

type contextKey int

const (
	connKey contextKey = iota
	modeKey
)

// mode says how a request reaches the API server.
type mode struct {
	// user is set when the gateway impersonates it with its own credentials.
	user    *auth.User
	upgrade bool
}

func New(cfg Config, authn *auth.Authenticator, authz *auth.Authorizer, rows *Rows, timeline *TimelineSource) (*Gateway, error) {
	u, err := url.Parse(cfg.Upstream.Host)
	if err != nil {
		return nil, err
	}
	if cfg.ConnectionAgeGrace == 0 {
		cfg.ConnectionAgeGrace = time.Minute
	}
	if cfg.UpstreamCheckInterval == 0 {
		cfg.UpstreamCheckInterval = defaultUpstreamCheckInterval
	}
	if cfg.UpstreamFailAfter == 0 {
		cfg.UpstreamFailAfter = defaultUpstreamFailAfter
	}
	transport, err := newTransport(cfg.Upstream)
	if err != nil {
		return nil, err
	}
	g := &Gateway{
		cfg: cfg, upstream: u, authn: authn, authz: authz, rows: rows, timeline: timeline,
		draining: make(chan struct{}), watches: map[*http.Request]context.CancelFunc{},
	}
	g.proxy = &httputil.ReverseProxy{
		Rewrite:        g.rewrite,
		Transport:      transport,
		FlushInterval:  -1,
		ModifyResponse: g.modifyResponse,
		ErrorHandler:   g.proxyError,
		ErrorLog:       log.Default(),
	}
	return g, nil
}

// ConnContext gives every client connection its start and its maximum age.
func (g *Gateway) ConnContext(ctx context.Context, _ net.Conn) context.Context {
	info := &connInfo{start: time.Now()}
	if g.cfg.MaxConnectionAge > 0 {
		jitter := 0.9 + rand.Float64()*0.2
		info.maxAge = time.Duration(float64(g.cfg.MaxConnectionAge) * jitter)
	}
	return context.WithValue(ctx, connKey, info)
}

// ConnState counts the open connections. A hijacked connection is counted until its handler ends.
func (g *Gateway) ConnState(_ net.Conn, state http.ConnState) {
	switch state {
	case http.StateNew:
		metrics.ActiveConnections.Inc()
	case http.StateClosed, http.StateHijacked:
		metrics.ActiveConnections.Dec()
	}
}

// remaining is how long the connection of a request's context may still be used, and whether it has reached
// its age.
func remaining(ctx context.Context) (time.Duration, bool) {
	info, _ := ctx.Value(connKey).(*connInfo)
	if info == nil || info.maxAge == 0 {
		return 0, false
	}
	left := info.maxAge - time.Since(info.start)
	return left, left <= 0
}

func (g *Gateway) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(Prefix+"/healthz", g.serveHealth)
	mux.HandleFunc(Prefix+"/rows", func(w http.ResponseWriter, r *http.Request) { g.serveRows(w, r, false) })
	mux.HandleFunc(Prefix+"/rows/watch", func(w http.ResponseWriter, r *http.Request) { g.serveRows(w, r, true) })
	mux.HandleFunc(Prefix+"/timeline", g.serveTimeline)
	mux.HandleFunc(Prefix+"/", func(w http.ResponseWriter, r *http.Request) {
		writeStatus(w, http.StatusNotFound, "NotFound", "no such Freelens endpoint")
	})
	mux.HandleFunc("/", g.serveAPI)
	return mux
}

func (g *Gateway) serveHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	status := "ok"
	if g.UpstreamUnavailable() {
		status = "upstream-unavailable"
		w.WriteHeader(http.StatusServiceUnavailable)
	}
	_ = json.NewEncoder(w).Encode(map[string]string{"status": status, "version": g.cfg.Version})
}

var impersonationHeaders = []string{"Impersonate-User", "Impersonate-Group", "Impersonate-Uid"}

func hasImpersonation(h http.Header) bool {
	for name := range h {
		if strings.HasPrefix(strings.ToLower(name), "impersonate-") {
			return true
		}
	}
	return false
}

func isUpgrade(r *http.Request) bool {
	for _, v := range r.Header.Values("Connection") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
				return true
			}
		}
	}
	return false
}

func isWatch(r *http.Request) bool {
	q := r.URL.Query()
	if w := q.Get("watch"); w == "true" || w == "1" {
		return true
	}
	return strings.Contains(r.URL.Path, "/watch/")
}

// serveAPI forwards a Kubernetes API request. A bearer token, or no credentials, go on unchanged, so
// that the API server sees the caller itself. A verified client certificate cannot be passed on: the
// gateway impersonates its user with its own credentials instead.
func (g *Gateway) serveAPI(w http.ResponseWriter, r *http.Request) {
	m := &mode{upgrade: isUpgrade(r)}
	if g.cfg.ClientCertificates {
		if cert := auth.VerifiedCertificate(r); cert != nil {
			// The gateway's credentials may impersonate anyone, so a request must not choose whom.
			if hasImpersonation(r.Header) {
				metrics.Requests.WithLabelValues("api", "403").Inc()
				writeStatus(w, http.StatusForbidden, "Forbidden", "impersonation is not available to client certificates through the Freelens server")
				return
			}
			m.user = auth.CertificateUser(cert)
		}
	}
	watch := isWatch(r)
	if m.upgrade || watch {
		metrics.ActiveWatches.Inc()
		defer metrics.ActiveWatches.Dec()
	}
	if m.upgrade {
		// The connection leaves the server's accounting when it is hijacked; count it until it ends.
		metrics.ActiveConnections.Inc()
		defer metrics.ActiveConnections.Dec()
		g.upgradedN.Add(1)
		defer g.upgradedN.Add(-1)
	} else if watch {
		var done func()
		r, done = g.trackWatch(r)
		defer done()
	}
	r = r.WithContext(context.WithValue(r.Context(), modeKey, m))
	rec := &statusRecorder{ResponseWriter: w}
	g.proxy.ServeHTTP(rec, r)
	metrics.Requests.WithLabelValues("api", strconv.Itoa(rec.code())).Inc()
}

// trackWatch lets Drain end the watch: the request's context is cancelled, which ends the response, and
// the client watches again, on another replica. A watch that starts while the gateway drains ends at once.
func (g *Gateway) trackWatch(r *http.Request) (*http.Request, func()) {
	ctx, cancel := context.WithCancel(r.Context())
	r = r.WithContext(ctx)
	g.watchMu.Lock()
	g.watches[r] = cancel
	g.watchMu.Unlock()
	select {
	case <-g.draining:
		cancel()
	default:
	}
	return r, func() {
		g.watchMu.Lock()
		delete(g.watches, r)
		g.watchMu.Unlock()
		cancel()
	}
}

// Leave makes the gateway report that it is shutting down, and nothing else: it goes on serving
// while the Service stops sending it new connections.
func (g *Gateway) Leave() { g.leaving.Store(true) }

// Draining is whether the gateway is shutting down: Leave or Drain has been called.
func (g *Gateway) Draining() bool {
	if g.leaving.Load() {
		return true
	}
	select {
	case <-g.draining:
		return true
	default:
		return false
	}
}

// StartDrain makes the gateway end its rows streams and its watches, and returns at once.
func (g *Gateway) StartDrain() {
	g.drainOnce.Do(func() { close(g.draining) })
	g.watchMu.Lock()
	for _, cancel := range g.watches {
		cancel()
	}
	g.watchMu.Unlock()
}

// Drain ends the rows streams and the watches, which the clients start again elsewhere, and then
// waits until the upgraded connections (exec, attach, port-forward), which nothing else waits for,
// have ended, or ctx ends. The base context of the server is not cancelled: that would cut them at once.
func (g *Gateway) Drain(ctx context.Context) {
	g.StartDrain()
	t := time.NewTicker(50 * time.Millisecond)
	defer t.Stop()
	for g.upgradedN.Load() > 0 {
		select {
		case <-ctx.Done():
			log.Printf("gateway: %d upgraded connections are still open at the end of the drain", g.upgradedN.Load())
			return
		case <-t.C:
		}
	}
}

func (g *Gateway) rewrite(pr *httputil.ProxyRequest) {
	pr.SetURL(g.upstream)
	pr.SetXForwarded()
	m, _ := pr.In.Context().Value(modeKey).(*mode)
	if m != nil && m.user != nil {
		pr.Out.Header.Del("Authorization")
		for _, h := range impersonationHeaders {
			pr.Out.Header.Del(h)
		}
		pr.Out.Header.Set("Impersonate-User", m.user.Name)
		for _, group := range m.user.Groups {
			pr.Out.Header.Add("Impersonate-Group", group)
		}
	}
	if isWatch(pr.In) {
		g.capWatch(pr)
	}
}

// capWatch makes the API server end a watch by the time its connection reaches its age, at a clean
// point between events. The client then watches again from where it was, on a new request, which
// the connection past its age answers with a close: the next connection may reach another replica.
func (g *Gateway) capWatch(pr *httputil.ProxyRequest) {
	left, ok := remaining(pr.In.Context())
	if left == 0 && !ok {
		return
	}
	limit := max(left, g.cfg.ConnectionAgeGrace)
	q := pr.Out.URL.Query()
	if asked, err := strconv.Atoi(q.Get("timeoutSeconds")); err == nil && asked > 0 && time.Duration(asked)*time.Second <= limit {
		return
	}
	q.Set("timeoutSeconds", strconv.Itoa(int(limit.Seconds())))
	pr.Out.URL.RawQuery = q.Encode()
}

// modifyResponse asks the client to close a connection past its age: HTTP/1.1 closes it after this
// response, HTTP/2 sends GOAWAY and closes it once its streams have ended.
func (g *Gateway) modifyResponse(resp *http.Response) error {
	if resp.StatusCode == http.StatusSwitchingProtocols {
		return nil
	}
	if _, past := remaining(resp.Request.Context()); past {
		resp.Header.Set("Connection", "close")
		if info, _ := resp.Request.Context().Value(connKey).(*connInfo); info != nil && info.rotated.CompareAndSwap(false, true) {
			metrics.RotatedConnections.Inc()
		}
	}
	return nil
}

func (g *Gateway) proxyError(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() != nil {
		return
	}
	log.Printf("proxying %s %s: %v", r.Method, r.URL.Path, err)
	writeStatus(w, http.StatusBadGateway, "ServiceUnavailable", "the Freelens server could not reach the API server: "+err.Error())
}

// writeStatus answers with a Kubernetes Status, which is what clients of the API read an error from.
func writeStatus(w http.ResponseWriter, code int, reason, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(metav1.Status{
		TypeMeta: metav1.TypeMeta{Kind: "Status", APIVersion: "v1"},
		Status:   metav1.StatusFailure,
		Message:  message,
		Reason:   metav1.StatusReason(reason),
		Code:     int32(code),
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) code() int {
	if s.status == 0 {
		return http.StatusOK
	}
	return s.status
}

func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }
