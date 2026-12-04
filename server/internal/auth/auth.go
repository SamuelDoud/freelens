// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package auth tells who sends a request to the server's own endpoints, and asks the API server what
// that user may do.
package auth

import (
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"

	authenticationv1 "k8s.io/api/authentication/v1"
	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/cache"
	"k8s.io/client-go/kubernetes"
)

// User is a Kubernetes identity as the API server knows it.
type User struct {
	Name   string
	UID    string
	Groups []string
	Extra  map[string][]string
}

// key identifies the user for the caches of decisions.
func (u *User) key() string {
	var b strings.Builder
	b.WriteString(u.Name)
	b.WriteByte(0)
	b.WriteString(u.UID)
	for _, g := range u.Groups {
		b.WriteByte(0)
		b.WriteString(g)
	}
	keys := make([]string, 0, len(u.Extra))
	for k := range u.Extra {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		b.WriteByte(1)
		b.WriteString(k)
		for _, v := range u.Extra[k] {
			b.WriteByte(0)
			b.WriteString(v)
		}
	}
	return b.String()
}

// ErrUnauthenticated: the request carries no credentials the server accepts.
var ErrUnauthenticated = errors.New("unauthenticated")

// CertificateUser is the user of a client certificate the TLS handshake verified against the
// cluster's client CA: the common name is the user, the organizations its groups, as the API server
// reads them.
func CertificateUser(cert *x509.Certificate) *User {
	return &User{Name: cert.Subject.CommonName, Groups: append([]string(nil), cert.Subject.Organization...)}
}

// VerifiedCertificate is the client certificate of a request, when the handshake verified one.
func VerifiedCertificate(r *http.Request) *x509.Certificate {
	if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 || len(r.TLS.VerifiedChains[0]) == 0 {
		return nil
	}
	return r.TLS.VerifiedChains[0][0]
}

// BearerToken is the token of an `Authorization: Bearer` header.
func BearerToken(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

// Authenticator identifies callers: by their verified client certificate, or by their bearer token
// through a TokenReview, whose answers it keeps briefly.
type Authenticator struct {
	client    kubernetes.Interface
	audiences []string
	cache     *cache.LRUExpireCache
	ttl       time.Duration
	// certificates is whether a verified client certificate identifies its user.
	certificates bool
}

func NewAuthenticator(client kubernetes.Interface, audiences []string, ttl time.Duration, certificates bool) *Authenticator {
	return &Authenticator{client: client, audiences: audiences, cache: cache.NewLRUExpireCache(10_000), ttl: ttl, certificates: certificates}
}

type reviewResult struct {
	user *User
	err  error
}

// Authenticate identifies the caller as the API server would: a verified client certificate first,
// then a bearer token.
func (a *Authenticator) Authenticate(r *http.Request) (*User, error) {
	if a.certificates {
		if cert := VerifiedCertificate(r); cert != nil {
			return CertificateUser(cert), nil
		}
	}
	token := BearerToken(r)
	if token == "" {
		return nil, ErrUnauthenticated
	}
	return a.ReviewToken(r.Context(), token)
}

// ReviewToken asks the API server whose token this is.
func (a *Authenticator) ReviewToken(ctx context.Context, token string) (*User, error) {
	sum := sha256.Sum256([]byte(token))
	key := hex.EncodeToString(sum[:])
	if v, ok := a.cache.Get(key); ok {
		res := v.(reviewResult)
		return res.user, res.err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	review, err := a.client.AuthenticationV1().TokenReviews().Create(ctx, &authenticationv1.TokenReview{
		Spec: authenticationv1.TokenReviewSpec{Token: token, Audiences: a.audiences},
	}, metav1.CreateOptions{})
	if err != nil {
		// Not kept: the API server may answer the next time.
		return nil, err
	}
	res := reviewResult{err: ErrUnauthenticated}
	if review.Status.Authenticated {
		u := review.Status.User
		user := &User{Name: u.Username, UID: u.UID, Groups: u.Groups}
		if len(u.Extra) > 0 {
			user.Extra = map[string][]string{}
			for k, v := range u.Extra {
				user.Extra[k] = v
			}
		}
		res = reviewResult{user: user}
	}
	ttl := a.ttl
	if res.err != nil {
		ttl = min(ttl, 10*time.Second)
	}
	a.cache.Add(key, res, ttl)
	return res.user, res.err
}

// Authorizer asks the API server, with SubjectAccessReviews, what a user may do, and keeps the
// answers briefly. It asks a bounded number of questions at once.
type Authorizer struct {
	client kubernetes.Interface
	cache  *cache.LRUExpireCache
	ttl    time.Duration
	slots  chan struct{}
}

func NewAuthorizer(client kubernetes.Interface, ttl time.Duration, concurrency int) *Authorizer {
	return &Authorizer{client: client, cache: cache.NewLRUExpireCache(100_000), ttl: ttl, slots: make(chan struct{}, concurrency)}
}

// Allowed answers whether user may verb the resource of group in namespace ("" for every namespace,
// or for a resource without one).
func (a *Authorizer) Allowed(ctx context.Context, user *User, verb, group, resource, namespace string) (bool, error) {
	key := user.key() + "\x02" + verb + "\x00" + group + "\x00" + resource + "\x00" + namespace
	if v, ok := a.cache.Get(key); ok {
		return v.(bool), nil
	}
	select {
	case a.slots <- struct{}{}:
	case <-ctx.Done():
		return false, ctx.Err()
	}
	defer func() { <-a.slots }()
	extra := map[string]authorizationv1.ExtraValue{}
	for k, v := range user.Extra {
		extra[k] = v
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	review, err := a.client.AuthorizationV1().SubjectAccessReviews().Create(ctx, &authorizationv1.SubjectAccessReview{
		Spec: authorizationv1.SubjectAccessReviewSpec{
			User: user.Name, UID: user.UID, Groups: user.Groups, Extra: extra,
			ResourceAttributes: &authorizationv1.ResourceAttributes{Verb: verb, Group: group, Resource: resource, Namespace: namespace},
		},
	}, metav1.CreateOptions{})
	if err != nil {
		return false, err
	}
	a.cache.Add(key, review.Status.Allowed, a.ttl)
	return review.Status.Allowed, nil
}

// AllowedNamespaces answers in which of the namespaces user may verb the resource: all of them
// when it may in every namespace, otherwise the set it may.
func (a *Authorizer) AllowedNamespaces(ctx context.Context, user *User, verb, group, resource string, namespaces []string) (all bool, allowed map[string]bool, err error) {
	if ok, err := a.Allowed(ctx, user, verb, group, resource, ""); err != nil || ok {
		return ok, nil, err
	}
	allowed = map[string]bool{}
	type answer struct {
		ns string
		ok bool
	}
	answers := make(chan answer, len(namespaces))
	errs := make(chan error, len(namespaces))
	for _, ns := range namespaces {
		go func() {
			ok, err := a.Allowed(ctx, user, verb, group, resource, ns)
			if err != nil {
				errs <- err
				return
			}
			answers <- answer{ns, ok}
		}()
	}
	for range namespaces {
		select {
		case ans := <-answers:
			if ans.ok {
				allowed[ans.ns] = true
			}
		case e := <-errs:
			err = e
		}
	}
	return false, allowed, err
}
