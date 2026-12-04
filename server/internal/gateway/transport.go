// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package gateway

import (
	"net/http"

	"k8s.io/client-go/rest"
)

// transport picks, for each request, the way to the API server: without credentials of its own for
// a caller whose credentials go through, or with the gateway's for one it impersonates; and over
// HTTP/1.1 for an upgrade, which HTTP/2 cannot carry.
type transport struct {
	pass, passUpgrade, own, ownUpgrade http.RoundTripper
}

func http1(cfg *rest.Config) *rest.Config {
	c := rest.CopyConfig(cfg)
	c.TLSClientConfig.NextProtos = []string{"http/1.1"}
	return c
}

func newTransport(upstream *rest.Config) (*transport, error) {
	anonymous := rest.AnonymousClientConfig(upstream)
	t := &transport{}
	var err error
	if t.pass, err = rest.TransportFor(anonymous); err != nil {
		return nil, err
	}
	if t.passUpgrade, err = rest.TransportFor(http1(anonymous)); err != nil {
		return nil, err
	}
	if t.own, err = rest.TransportFor(upstream); err != nil {
		return nil, err
	}
	if t.ownUpgrade, err = rest.TransportFor(http1(upstream)); err != nil {
		return nil, err
	}
	return t, nil
}

func (t *transport) RoundTrip(r *http.Request) (*http.Response, error) {
	m, _ := r.Context().Value(modeKey).(*mode)
	switch {
	case m != nil && m.user != nil && m.upgrade:
		return t.ownUpgrade.RoundTrip(r)
	case m != nil && m.user != nil:
		return t.own.RoundTrip(r)
	case m != nil && m.upgrade:
		return t.passUpgrade.RoundTrip(r)
	default:
		return t.pass.RoundTrip(r)
	}
}
