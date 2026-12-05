// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/leaderelection/resourcelock"

	"freelens-server/internal/gateway"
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

func newGateway(t *testing.T) *gateway.Gateway {
	t.Helper()
	gw, err := gateway.New(gateway.Config{Upstream: &rest.Config{Host: "https://127.0.0.1:1"}}, nil, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	return gw
}

func TestTheGatewayDoesNotExitWhileARequestIsInFlightAndIsNotReadyDuringTheDelay(t *testing.T) {
	gw := newGateway(t)
	started, release := make(chan struct{}), make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("/slow", func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-release
		_, _ = w.Write([]byte("done"))
	})
	srv := &http.Server{Handler: mux}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	probe := httptest.NewServer(probeHandler(func() bool { return !gw.Draining() }, nil))
	defer probe.Close()

	ctx, stop := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- serveGateway(ctx, srv, ln, gw, 600*time.Millisecond, 10*time.Second) }()

	reply := make(chan string, 1)
	go func() {
		resp, err := http.Get("http://" + ln.Addr().String() + "/slow")
		if err != nil {
			reply <- err.Error()
			return
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		reply <- string(body)
	}()
	<-started

	status := func() int {
		resp, err := http.Get(probe.URL + "/readyz")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if got := status(); got != http.StatusOK {
		t.Fatalf("readyz before the signal: %d", got)
	}
	stop()
	time.Sleep(150 * time.Millisecond)
	if got := status(); got != http.StatusServiceUnavailable {
		t.Fatalf("readyz during the delay: %d, want 503", got)
	}
	select {
	case <-served:
		t.Fatal("serveGateway returned while a request was in flight")
	case <-time.After(1200 * time.Millisecond):
	}
	close(release)
	if got := <-reply; got != "done" {
		t.Fatalf("the request in flight was cut: %q", got)
	}
	select {
	case err := <-served:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serveGateway did not return once the request had ended")
	}
}

func TestTheGatewayExitsAtTheTimeoutWhenARequestDoesNotEnd(t *testing.T) {
	gw := newGateway(t)
	started := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("/stuck", func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
	})
	srv := &http.Server{Handler: mux}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	ctx, stop := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- serveGateway(ctx, srv, ln, gw, 0, 500*time.Millisecond) }()
	go func() {
		resp, err := http.Get("http://" + ln.Addr().String() + "/stuck")
		if err == nil {
			resp.Body.Close()
		}
	}()
	<-started
	stop()
	select {
	case <-served:
	case <-time.After(5 * time.Second):
		t.Fatal("serveGateway did not give up at its timeout")
	}
}

func TestAnIdleGatewayExitsAfterTheDelayWhateverTheTimeout(t *testing.T) {
	gw := newGateway(t)
	srv := &http.Server{Handler: http.NewServeMux()}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	ctx, stop := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- serveGateway(ctx, srv, ln, gw, 50*time.Millisecond, time.Hour) }()
	time.Sleep(100 * time.Millisecond)
	started := time.Now()
	stop()
	select {
	case <-served:
	case <-time.After(time.Second):
		t.Fatal("an idle gateway waited for the drain timeout")
	}
	if time.Since(started) > time.Second {
		t.Fatalf("an idle gateway took %s to exit", time.Since(started))
	}
}
