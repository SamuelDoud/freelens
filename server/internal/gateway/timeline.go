// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"freelens-server/internal/auth"
	"freelens-server/internal/metrics"
	"freelens-server/internal/timeline"
)

// recorderError is an answer of the recorder that is not a page; it keeps the pause the recorder
// asked for, so that the gateway's own answer carries it on.
type recorderError struct {
	status     string
	retryAfter string
}

func (e *recorderError) Error() string { return fmt.Sprintf("the recorder answered %s", e.status) }

// TimelineSource reads the recorder's history, with a token of the gateway's ServiceAccount meant
// for the recorder only.
type TimelineSource struct {
	base      string
	tokenFile string
	client    *http.Client

	mu        sync.Mutex
	token     string
	tokenRead time.Time
}

func NewTimelineSource(base, tokenFile string) *TimelineSource {
	return &TimelineSource{base: strings.TrimRight(base, "/"), tokenFile: tokenFile, client: &http.Client{Timeout: 30 * time.Second}}
}

// bearer reads the projected token again every minute, as the kubelet renews it.
func (s *TimelineSource) bearer() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token == "" || time.Since(s.tokenRead) > time.Minute {
		b, err := os.ReadFile(s.tokenFile)
		if err != nil {
			return "", err
		}
		s.token, s.tokenRead = strings.TrimSpace(string(b)), time.Now()
	}
	return s.token, nil
}

// Page reads one page of the recorder's records.
func (s *TimelineSource) Page(ctx context.Context, q timeline.Query) (timeline.Page, error) {
	var page timeline.Page
	v := url.Values{}
	set := func(k, val string) {
		if val != "" {
			v.Set(k, val)
		}
	}
	set("namespace", q.Namespace)
	set("kind", q.ObjectKind)
	set("name", q.Name)
	if !q.Since.IsZero() {
		set("since", q.Since.Format(time.RFC3339Nano))
	}
	if !q.Until.IsZero() {
		set("until", q.Until.Format(time.RFC3339Nano))
	}
	set("limit", strconv.Itoa(q.Limit))
	set("before", q.Before)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.base+"/internal/v1/timeline?"+v.Encode(), nil)
	if err != nil {
		return page, err
	}
	token, err := s.bearer()
	if err != nil {
		return page, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := s.client.Do(req)
	if err != nil {
		return page, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return page, &recorderError{status: resp.Status, retryAfter: resp.Header.Get("Retry-After")}
	}
	return page, json.NewDecoder(resp.Body).Decode(&page)
}

const (
	defaultTimelineLimit = 200
	maxTimelineLimit     = 2000
	// timelinePages bounds the pages one request reads from the recorder while it leaves out what
	// the caller may not see.
	timelinePages = 20
	timelinePage  = 500
)

// ParseTimelineQuery reads the parameters of `GET /freelens/v1/timeline`.
func ParseTimelineQuery(v url.Values) (timeline.Query, error) {
	q := timeline.Query{Namespace: v.Get("namespace"), ObjectKind: v.Get("kind"), Name: v.Get("name"), Limit: defaultTimelineLimit}
	for name, into := range map[string]*time.Time{"since": &q.Since, "until": &q.Until} {
		if s := v.Get(name); s != "" {
			t, err := time.Parse(time.RFC3339Nano, s)
			if err != nil {
				return q, fmt.Errorf("%s is not an RFC 3339 time", name)
			}
			*into = t
		}
	}
	if s := v.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n <= 0 {
			return q, fmt.Errorf("limit is not a positive number")
		}
		q.Limit = min(n, maxTimelineLimit)
	}
	return q, nil
}

func (g *Gateway) serveTimeline(w http.ResponseWriter, r *http.Request) {
	rec := &statusRecorder{ResponseWriter: w}
	defer func() { metrics.Requests.WithLabelValues("timeline", strconv.Itoa(rec.code())).Inc() }()
	w = rec
	if g.timeline == nil {
		writeStatus(w, http.StatusNotFound, "NotFound", "the timeline history is not enabled on this Freelens server")
		return
	}
	user, err := g.authn.Authenticate(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	q, err := ParseTimelineQuery(r.URL.Query())
	if err != nil {
		writeStatus(w, http.StatusBadRequest, "BadRequest", err.Error())
		return
	}
	resp, err := g.visibleTimeline(r.Context(), user, q)
	if err != nil {
		var busy *recorderError
		if errors.As(err, &busy) && busy.retryAfter != "" {
			w.Header().Set("Retry-After", busy.retryAfter)
		}
		writeStatus(w, http.StatusServiceUnavailable, "ServiceUnavailable", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// visibleTimeline reads pages of the recorder until it has the entries the caller may see: those
// about objects it may list.
func (g *Gateway) visibleTimeline(ctx context.Context, user *auth.User, q timeline.Query) (timeline.Response, error) {
	resp := timeline.Response{Entries: []timeline.Entry{}}
	want := q.Limit
	q.Limit = max(want, timelinePage)
	for range timelinePages {
		page, err := g.timeline.Page(ctx, q)
		if err != nil {
			return resp, err
		}
		if resp.Oldest == nil {
			resp.Oldest = page.Oldest
		}
		for i, rec := range page.Records {
			ok, err := g.mayList(ctx, user, rec.Access)
			if err != nil {
				return resp, fmt.Errorf("access review failed: %w", err)
			}
			if ok {
				resp.Entries = append(resp.Entries, rec.Entry)
				if len(resp.Entries) == want {
					resp.Truncated = i < len(page.Records)-1 || page.Next != ""
					return resp, nil
				}
			}
		}
		if page.Next == "" {
			return resp, nil
		}
		q.Before = page.Next
	}
	// The pages ran out before the recorder's history did
	resp.Truncated = true
	return resp, nil
}

// mayList asks first whether the user may list the resource everywhere, which most often settles it
// for every entry of the resource at once.
func (g *Gateway) mayList(ctx context.Context, user *auth.User, a timeline.Access) (bool, error) {
	ok, err := g.authz.Allowed(ctx, user, "list", a.Group, a.Resource, "")
	if err != nil || ok || a.Namespace == "" {
		return ok, err
	}
	return g.authz.Allowed(ctx, user, "list", a.Group, a.Resource, a.Namespace)
}
