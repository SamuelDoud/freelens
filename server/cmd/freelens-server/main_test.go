// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package main

import (
	"bytes"
	"context"
	"errors"
	"log"
	"os"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/tools/leaderelection/resourcelock"
)

var testTimings = electionTimings{LeaseDuration: 4 * time.Second, RenewDeadline: 3 * time.Second, RetryPeriod: 200 * time.Millisecond}

func testLock(t *testing.T, client *fake.Clientset) resourcelock.Interface {
	t.Helper()
	lock, err := resourcelock.New(resourcelock.LeasesResourceLock, "ns", "recorder",
		client.CoreV1(), client.CoordinationV1(), resourcelock.ResourceLockConfig{Identity: "pod-0"})
	if err != nil {
		t.Fatal(err)
	}
	return lock
}

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return &buf
}

func TestAFailingLeaderReleasesTheLeaseAndTheProcessExits(t *testing.T) {
	buf := captureLog(t)
	client := fake.NewClientset()
	boom := errors.New("opening timeline.db: database not open")
	result := make(chan error, 1)
	go func() {
		result <- runElection(context.Background(), testLock(t, client), testTimings, "recorder",
			func(context.Context) error { return boom }, func() {})
	}()
	select {
	case err := <-result:
		if !errors.Is(err, boom) {
			t.Fatalf("runElection returned %v, want the leader's error", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("runElection did not return after the leader failed: the lease is still renewed")
	}
	lease, err := client.CoordinationV1().Leases("ns").Get(context.Background(), "recorder", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if holder := lease.Spec.HolderIdentity; holder != nil && *holder != "" {
		t.Fatalf("the lease is still held by %q", *holder)
	}
	if !strings.Contains(buf.String(), "recorder: opening timeline.db: database not open") {
		t.Fatalf("the error is not in the log: %q", buf.String())
	}
}

func TestACancelledLeaderFinishesBeforeTheElectionReturns(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	finished := make(chan struct{})
	started := make(chan struct{})
	go func() {
		<-started
		cancel()
	}()
	err := runElection(ctx, testLock(t, fake.NewClientset()), testTimings, "recorder", func(ctx context.Context) error {
		close(started)
		<-ctx.Done()
		time.Sleep(300 * time.Millisecond)
		close(finished)
		return nil
	}, func() {})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-finished:
	default:
		t.Fatal("the election returned while the leader was still finishing")
	}
}
