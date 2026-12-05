// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	authenticationv1 "k8s.io/api/authentication/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"freelens-server/internal/auth"
)

func TestOnlyFourHistoryQueriesRunAtOnce(t *testing.T) {
	a := &API{}
	for i := 0; i < maxQueries; i++ {
		if !a.acquire() {
			t.Fatalf("query %d should have a slot", i+1)
		}
	}
	if a.acquire() {
		t.Fatal("a fifth query got a slot")
	}
	a.release()
	if !a.acquire() {
		t.Fatal("a slot freed by a finished query was not given again")
	}
}

func TestAQueryBeyondTheLimitIsToldToComeBack(t *testing.T) {
	r := newTestRecorder(t)
	close(r.synced)
	client := fake.NewClientset()
	client.PrependReactor("create", "tokenreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		tr := a.(k8stesting.CreateAction).GetObject().(*authenticationv1.TokenReview)
		tr.Status = authenticationv1.TokenReviewStatus{Authenticated: true, User: authenticationv1.UserInfo{Username: "gateway"}}
		return true, tr, nil
	})
	a := &API{Recorder: r, Authn: auth.NewAuthenticator(client, nil, time.Minute, false), Clients: map[string]bool{"gateway": true}}
	srv := httptest.NewServer(a.Handler())
	defer srv.Close()
	ask := func() *http.Response {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/internal/v1/timeline", nil)
		req.Header.Set("Authorization", "Bearer t")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}
	if resp := ask(); resp.StatusCode != http.StatusOK {
		t.Fatalf("a query with free slots: %d", resp.StatusCode)
	}
	for i := 0; i < maxQueries; i++ {
		a.acquire()
	}
	resp := ask()
	if resp.StatusCode != http.StatusServiceUnavailable || resp.Header.Get("Retry-After") != "1" {
		t.Fatalf("got %d with Retry-After %q", resp.StatusCode, resp.Header.Get("Retry-After"))
	}
	a.release()
	if resp := ask(); resp.StatusCode != http.StatusOK {
		t.Fatalf("a query after a slot was freed: %d", resp.StatusCode)
	}
}
