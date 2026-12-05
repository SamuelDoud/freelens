// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"freelens-server/internal/auth"
	"freelens-server/internal/timeline"
)

// API serves the recorder's history to the gateways, which filter it by each caller's RBAC: it
// answers only the clients it is told, identified by a token reviewed for its audience.
type API struct {
	Recorder *Recorder
	Authn    *auth.Authenticator
	// Clients are the usernames allowed, those of the gateways' ServiceAccounts.
	Clients map[string]bool

	slotsOnce sync.Once
	slots     chan struct{}
}

// maxQueries is how many history queries run at once: each can read tens of thousands of records, and
// the gateways of many users ask at the same time.
const maxQueries = 4

// acquire takes a slot for a query, or says there is none.
func (a *API) acquire() bool {
	a.slotsOnce.Do(func() { a.slots = make(chan struct{}, maxQueries) })
	select {
	case a.slots <- struct{}{}:
		return true
	default:
		return false
	}
}

func (a *API) release() { <-a.slots }

func (a *API) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/internal/v1/timeline", a.serveTimeline)
	return mux
}

func (a *API) serveTimeline(w http.ResponseWriter, r *http.Request) {
	token := auth.BearerToken(r)
	if token == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	user, err := a.Authn.ReviewToken(r.Context(), token)
	if errors.Is(err, auth.ErrUnauthenticated) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if err != nil {
		http.Error(w, "token review failed: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	if !a.Clients[user.Name] {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	select {
	case <-a.Recorder.Synced():
	default:
		http.Error(w, "the recorder is starting", http.StatusServiceUnavailable)
		return
	}
	q, err := ParseQuery(r.URL.Query())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if !a.acquire() {
		w.Header().Set("Retry-After", "1")
		http.Error(w, "too many history queries at once", http.StatusServiceUnavailable)
		return
	}
	defer a.release()
	page, err := a.Recorder.store.Query(q)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if page.Records == nil {
		page.Records = []timeline.Record{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(page)
}

// ParseQuery reads the query the gateway sends.
func ParseQuery(v url.Values) (timeline.Query, error) {
	q := timeline.Query{Namespace: v.Get("namespace"), ObjectKind: v.Get("kind"), Name: v.Get("name"), Before: v.Get("before")}
	for name, into := range map[string]*time.Time{"since": &q.Since, "until": &q.Until} {
		if s := v.Get(name); s != "" {
			t, err := time.Parse(time.RFC3339Nano, s)
			if err != nil {
				return q, errors.New(name + " is not an RFC 3339 time")
			}
			*into = t
		}
	}
	q.Limit, _ = strconv.Atoi(v.Get("limit"))
	q.Limit = min(max(q.Limit, 1), 2000)
	return q, nil
}
