// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package web

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"freelens-reports/internal/limit"
	"freelens-reports/internal/pow"
	"freelens-reports/internal/store"
)

type fixture struct {
	handler http.Handler
	store   *store.Store
	now     *time.Time
}

func newFixture(t *testing.T, reportsInTotal int) *fixture {
	t.Helper()
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	s, err := store.Open(t.TempDir(), store.Limits{MaxAge: time.Hour * 24, MaxReports: 100, MaxBytes: 10 << 20}, clock)
	if err != nil {
		t.Fatal(err)
	}
	verifier, _ := pow.New(4, 10*time.Minute, 100, clock)
	keys, _ := limit.NewClientKeys(true)
	handler, err := Handler(Config{
		BasePath: "/bug-reports", AdminUser: "admin", AdminPassword: "secret",
		Store: s, Verifier: verifier, ClientKeys: keys, Metrics: NewMetrics(), Now: clock,
		ChallengesPerClient: limit.New(100, clock, limit.Rule{Max: 30, Window: time.Hour}),
		ReportsPerClient:    limit.New(100, clock, limit.Rule{Max: 3, Window: time.Hour}),
		LoginFailures:       limit.New(100, clock, limit.Rule{Max: 2, Window: time.Minute}),
		ChallengesInTotal:   limit.New(1, clock, limit.Rule{Max: 1000, Window: time.Hour}),
		ReportsInTotal:      limit.New(1, clock, limit.Rule{Max: reportsInTotal, Window: 24 * time.Hour}),
	})
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{handler: handler, store: s, now: &now}
}

func (f *fixture) do(r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

func (f *fixture) send(t *testing.T, ip, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest("GET", "/bug-reports/api/challenge", nil)
	r.Header.Set("CF-Connecting-IP", ip)
	w := f.do(r)
	if w.Code != http.StatusOK {
		t.Fatalf("challenge: %d %s", w.Code, w.Body)
	}
	var issued pow.Issued
	json.Unmarshal(w.Body.Bytes(), &issued)
	nonce := ""
	for i := 0; ; i++ {
		nonce = strconv.Itoa(i)
		if pow.LeadingZeroBits(pow.Digest(issued.Challenge, nonce, []byte(body))) >= issued.Difficulty {
			break
		}
	}
	post := httptest.NewRequest("POST", "/bug-reports/api", strings.NewReader(body))
	post.Header.Set("Content-Type", "application/json")
	post.Header.Set("CF-Connecting-IP", ip)
	post.Header.Set("X-Freelens-Challenge", issued.Challenge)
	post.Header.Set("X-Freelens-Nonce", nonce)
	return f.do(post)
}

const bugBody = `{"schema":1,"kind":"bug","source":"app","description":"<script>alert(1)</script> it broke","app":{"version":"2.11.0","os":"linux"}}`

func TestSubmitAndRead(t *testing.T) {
	f := newFixture(t, 100)
	w := f.send(t, "203.0.113.1", bugBody)
	if w.Code != http.StatusCreated {
		t.Fatalf("submit: %d %s", w.Code, w.Body)
	}
	var created struct{ ID string }
	json.Unmarshal(w.Body.Bytes(), &created)
	if !strings.HasPrefix(created.ID, "R-") {
		t.Fatalf("id %q", created.ID)
	}

	r := httptest.NewRequest("GET", "/bug-reports/admin/r/"+created.ID, nil)
	r.SetBasicAuth("admin", "secret")
	page := f.do(r)
	if page.Code != http.StatusOK {
		t.Fatalf("show: %d", page.Code)
	}
	if strings.Contains(page.Body.String(), "<script>alert") || !strings.Contains(page.Body.String(), "&lt;script&gt;") {
		t.Fatal("report content must be escaped")
	}
	if !strings.Contains(page.Header().Get("Content-Security-Policy"), "script-src 'self'") {
		t.Fatal("missing CSP")
	}

	r = httptest.NewRequest("GET", "/bug-reports/admin/r/"+created.ID+".json", nil)
	r.SetBasicAuth("admin", "secret")
	if download := f.do(r); download.Code != 200 || !strings.Contains(download.Body.String(), `"receivedAt"`) {
		t.Fatalf("json: %d", download.Code)
	}

	r = httptest.NewRequest("GET", "/bug-reports/admin?kind=bug", nil)
	r.SetBasicAuth("admin", "secret")
	if list := f.do(r); !strings.Contains(list.Body.String(), created.ID) {
		t.Fatal("list misses the report")
	}

	r = httptest.NewRequest("POST", "/bug-reports/admin/r/"+created.ID+"/delete", nil)
	r.SetBasicAuth("admin", "secret")
	r.Header.Set("Origin", "https://evil.example")
	if refused := f.do(r); refused.Code != http.StatusForbidden {
		t.Fatalf("cross-site delete: %d", refused.Code)
	}
	r.Header.Set("Origin", "http://"+r.Host)
	if deleted := f.do(r); deleted.Code != http.StatusSeeOther {
		t.Fatalf("delete: %d", deleted.Code)
	}
	if count, _ := f.store.Stats(); count != 0 {
		t.Fatal("not deleted")
	}
}

func TestRefusals(t *testing.T) {
	f := newFixture(t, 100)

	wrongType := httptest.NewRequest("POST", "/bug-reports/api", strings.NewReader(bugBody))
	wrongType.Header.Set("Content-Type", "text/plain")
	if w := f.do(wrongType); w.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("media type: %d", w.Code)
	}

	large := httptest.NewRequest("POST", "/bug-reports/api", strings.NewReader(strings.Repeat("x", MaxBody+1)))
	large.Header.Set("Content-Type", "application/json")
	if w := f.do(large); w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("too large: %d", w.Code)
	}

	noWork := httptest.NewRequest("POST", "/bug-reports/api", strings.NewReader(bugBody))
	noWork.Header.Set("Content-Type", "application/json")
	noWork.Header.Set("CF-Connecting-IP", "198.51.100.7")
	if w := f.do(noWork); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "proof-of-work") {
		t.Fatalf("no proof of work: %d %s", w.Code, w.Body)
	}

	if w := f.send(t, "198.51.100.8", `{"schema":1,"kind":"bug","description":""}`); w.Code != http.StatusBadRequest {
		t.Fatalf("invalid: %d", w.Code)
	}

	for i := 0; i < 2; i++ {
		if w := f.send(t, "198.51.100.9", bugBody); w.Code != http.StatusCreated {
			t.Fatalf("report %d: %d", i, w.Code)
		}
	}
	// The third request from this client within the hour
	limited := f.send(t, "198.51.100.9", bugBody)
	limited2 := f.send(t, "198.51.100.9", bugBody)
	if limited.Code != http.StatusCreated || limited2.Code != http.StatusTooManyRequests || limited2.Header().Get("Retry-After") == "" {
		t.Fatalf("per client: %d %d", limited.Code, limited2.Code)
	}
}

func TestTotalLimit(t *testing.T) {
	f := newFixture(t, 1)
	if w := f.send(t, "203.0.113.1", bugBody); w.Code != http.StatusCreated {
		t.Fatalf("first: %d", w.Code)
	}
	if w := f.send(t, "203.0.113.2", bugBody); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("over the day's total: %d", w.Code)
	}
}

func TestExpiredChallenge(t *testing.T) {
	f := newFixture(t, 100)
	r := httptest.NewRequest("GET", "/bug-reports/api/challenge", nil)
	var issued pow.Issued
	json.Unmarshal(f.do(r).Body.Bytes(), &issued)
	*f.now = f.now.Add(time.Hour)
	post := httptest.NewRequest("POST", "/bug-reports/api", strings.NewReader(bugBody))
	post.Header.Set("Content-Type", "application/json")
	post.Header.Set("X-Freelens-Challenge", issued.Challenge)
	post.Header.Set("X-Freelens-Nonce", "1")
	if w := f.do(post); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "challenge-expired") {
		t.Fatalf("expired: %d %s", w.Code, w.Body)
	}
}

func TestAdminAuth(t *testing.T) {
	f := newFixture(t, 100)
	r := httptest.NewRequest("GET", "/bug-reports/admin", nil)
	if w := f.do(r); w.Code != http.StatusUnauthorized || w.Header().Get("WWW-Authenticate") == "" {
		t.Fatalf("anonymous: %d", w.Code)
	}
	r.SetBasicAuth("admin", "wrong")
	for i := 0; i < 2; i++ {
		if w := f.do(r); w.Code != http.StatusUnauthorized {
			t.Fatalf("wrong password %d: %d", i, w.Code)
		}
	}
	if w := f.do(r); w.Code != http.StatusTooManyRequests {
		t.Fatalf("lockout: %d", w.Code)
	}
}

func TestFormAndStatic(t *testing.T) {
	f := newFixture(t, 100)
	w := f.do(httptest.NewRequest("GET", "/bug-reports?description=%3Cb%3Ehi", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "&lt;b&gt;hi") {
		t.Fatalf("form: %d", w.Code)
	}
	script := f.do(httptest.NewRequest("GET", "/bug-reports/static/form.js", nil))
	body, _ := io.ReadAll(script.Body)
	if script.Code != 200 || !strings.Contains(string(body), "sha256FirstWord") {
		t.Fatalf("static: %d", script.Code)
	}
	if w := f.do(httptest.NewRequest("GET", "/bug-reports/healthz", nil)); w.Code != 200 {
		t.Fatalf("healthz: %d", w.Code)
	}
}
