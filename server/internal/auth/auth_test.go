// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package auth

import (
	"context"
	"testing"
	"time"

	authenticationv1 "k8s.io/api/authentication/v1"
	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func TestTokenReviewsAndAccessDecisionsAreKeptBriefly(t *testing.T) {
	client := fake.NewClientset()
	reviews, decisions := 0, 0
	client.PrependReactor("create", "tokenreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		reviews++
		tr := a.(k8stesting.CreateAction).GetObject().(*authenticationv1.TokenReview)
		tr.Status = authenticationv1.TokenReviewStatus{Authenticated: tr.Spec.Token == "good", User: authenticationv1.UserInfo{Username: "alice", Groups: []string{"devs"}}}
		return true, tr, nil
	})
	client.PrependReactor("create", "subjectaccessreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		decisions++
		sar := a.(k8stesting.CreateAction).GetObject().(*authorizationv1.SubjectAccessReview)
		sar.Status.Allowed = sar.Spec.ResourceAttributes.Namespace == "team-a"
		return true, sar, nil
	})
	authn := NewAuthenticator(client, nil, time.Minute, false)
	ctx := context.Background()
	for range 3 {
		u, err := authn.ReviewToken(ctx, "good")
		if err != nil || u.Name != "alice" {
			t.Fatalf("review: %v %v", u, err)
		}
	}
	if _, err := authn.ReviewToken(ctx, "bad"); err != ErrUnauthenticated {
		t.Fatalf("a bad token: %v", err)
	}
	if reviews != 2 {
		t.Fatalf("want one review per token, made %d", reviews)
	}

	authz := NewAuthorizer(client, time.Minute, 4)
	user := &User{Name: "alice", Groups: []string{"devs"}}
	for range 2 {
		all, allowed, err := authz.AllowedNamespaces(ctx, user, "list", "", "pods", []string{"team-a", "team-b"})
		if err != nil || all || !allowed["team-a"] || allowed["team-b"] {
			t.Fatalf("allowed: %v %v %v", all, allowed, err)
		}
	}
	if decisions != 3 {
		t.Fatalf("want 3 decisions (everywhere, team-a, team-b) made once, made %d", decisions)
	}
	other := &User{Name: "alice", Groups: []string{"admins"}}
	if _, _, _ = authz.AllowedNamespaces(ctx, other, "list", "", "pods", []string{"team-a"}); decisions != 5 {
		t.Fatalf("another identity must not reuse the decisions: %d", decisions)
	}
}
