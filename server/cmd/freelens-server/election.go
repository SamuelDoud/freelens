// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package main

import (
	"context"
	"errors"
	"log"
	"sync"
	"time"

	"k8s.io/client-go/tools/leaderelection"
	"k8s.io/client-go/tools/leaderelection/resourcelock"
)

type electionTimings struct {
	LeaseDuration, RenewDeadline, RetryPeriod time.Duration
}

// runElection holds the lease and runs lead while it does. When lead fails, the error is logged, the
// lease is released and the error returned, so that another replica takes over at once rather than
// after a replica that records nothing keeps renewing it.
func runElection(ctx context.Context, lock resourcelock.Interface, t electionTimings, name string, lead func(context.Context) error, stopped func()) error {
	leadCtx, cancelLead := context.WithCancel(ctx)
	defer cancelLead()
	var (
		mu       sync.Mutex
		firstErr error
		started  bool
	)
	leadDone := make(chan struct{})
	leaderelection.RunOrDie(leadCtx, leaderelection.LeaderElectionConfig{
		Lock:            lock,
		LeaseDuration:   t.LeaseDuration,
		RenewDeadline:   t.RenewDeadline,
		RetryPeriod:     t.RetryPeriod,
		ReleaseOnCancel: true,
		Name:            name,
		Callbacks: leaderelection.LeaderCallbacks{
			OnStartedLeading: func(ctx context.Context) {
				mu.Lock()
				started = true
				mu.Unlock()
				defer close(leadDone)
				if err := lead(ctx); err != nil {
					mu.Lock()
					if firstErr == nil {
						firstErr = err
						log.Printf("recorder: %v", err)
					}
					mu.Unlock()
					cancelLead()
				}
			},
			OnStoppedLeading: stopped,
		},
	})
	mu.Lock()
	wasLeading := started
	err := firstErr
	mu.Unlock()
	if wasLeading {
		// The final flush and the store's close belong to lead; the process must not exit before them.
		select {
		case <-leadDone:
		case <-time.After(30 * time.Second):
		}
	}
	if err != nil {
		return err
	}
	if ctx.Err() == nil {
		// Lost the lease while running: exit, to start again as a follower with nothing held.
		return errors.New("lost the recorder lease")
	}
	return nil
}
