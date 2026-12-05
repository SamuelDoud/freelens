// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package gateway

import (
	"context"
	"log"
	"net/http"
	"time"

	"freelens-server/internal/metrics"
)

const (
	defaultUpstreamCheckInterval = 10 * time.Second
	defaultUpstreamFailAfter     = 20 * time.Second
	upstreamCheckTimeout         = 5 * time.Second
)

// RunUpstreamCheck asks the API server's /readyz, with the gateway's own credentials, every
// interval until ctx ends. A gateway whose API server is gone is not a server worth moving to: after
// the checks have failed for a while it reports itself unhealthy, so that apps go back to the API
// server (which then fails for them as well, but not through a gateway that hides why).
func (g *Gateway) RunUpstreamCheck(ctx context.Context) {
	client := &http.Client{Transport: g.proxy.Transport.(*transport).own, Timeout: upstreamCheckTimeout}
	t := time.NewTicker(g.cfg.UpstreamCheckInterval)
	defer t.Stop()
	for {
		g.checkUpstream(ctx, client)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (g *Gateway) checkUpstream(ctx context.Context, client *http.Client) {
	err := func() error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.upstream.JoinPath("/readyz").String(), nil)
		if err != nil {
			return err
		}
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return &upstreamStatusError{resp.StatusCode}
		}
		return nil
	}()
	if ctx.Err() != nil {
		return
	}
	if err == nil {
		if g.failingSince.Swap(0) != 0 {
			log.Printf("gateway: the API server answers again")
		}
		metrics.UpstreamUp.Set(1)
		return
	}
	if g.failingSince.CompareAndSwap(0, time.Now().UnixNano()) {
		log.Printf("gateway: the API server does not answer /readyz: %v", err)
	}
	metrics.UpstreamUp.Set(0)
}

type upstreamStatusError struct{ code int }

func (e *upstreamStatusError) Error() string { return "answered " + http.StatusText(e.code) }

// UpstreamUnavailable is whether the API server has not answered for the gateway for a while.
func (g *Gateway) UpstreamUnavailable() bool {
	since := g.failingSince.Load()
	return since != 0 && time.Since(time.Unix(0, since)) >= g.cfg.UpstreamFailAfter
}
