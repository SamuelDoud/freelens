// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Command freelens-server is the optional in-cluster Freelens server: `gateway` serves the
// Kubernetes API and the Freelens endpoints to the desktop app, `recorder` keeps the timeline's
// history.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus/promhttp"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/metadata"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/leaderelection/resourcelock"

	"freelens-server/internal/auth"
	"freelens-server/internal/gateway"
	"freelens-server/internal/metrics"
	"freelens-server/internal/recorder"
	"freelens-server/internal/store"
)

// version is set at build time.
var version = "dev"

const serviceAccountCA = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: freelens-server gateway|recorder|version [flags]")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	var err error
	switch os.Args[1] {
	case "gateway":
		err = runGateway(ctx, os.Args[2:])
	case "recorder":
		err = runRecorder(ctx, os.Args[2:])
	case "version":
		fmt.Println(version)
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil {
		log.Fatal(err)
	}
}

// clusterConfig is the in-cluster configuration, or the one of $KUBECONFIG for a run outside.
func clusterConfig(userAgent string) (*rest.Config, error) {
	cfg, err := rest.InClusterConfig()
	if errors.Is(err, rest.ErrNotInCluster) {
		cfg, err = kubeconfig()
	}
	if err != nil {
		return nil, err
	}
	cfg.UserAgent = userAgent + "/" + version
	cfg.QPS, cfg.Burst = 100, 200
	return cfg, nil
}

// probeHandler serves health, readiness and metrics. healthy may be nil, which is always healthy.
func probeHandler(ready, healthy func() bool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		if healthy != nil && !healthy() {
			http.Error(w, "unhealthy", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, _ *http.Request) {
		if !ready() {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("ok"))
	})
	mux.Handle("/metrics", promhttp.HandlerFor(metrics.Registry, promhttp.HandlerOpts{}))
	return mux
}

// probes serves health, readiness and metrics on their own plain port, apart from the API.
func probes(addr string, ready, healthy func() bool) *http.Server {
	srv := &http.Server{Addr: addr, Handler: probeHandler(ready, healthy), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("probes: %v", err)
		}
	}()
	return srv
}

func runGateway(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("gateway", flag.ExitOnError)
	listen := fs.String("listen", ":8443", "address of the API and Freelens endpoints (TLS)")
	probeListen := fs.String("probe-listen", ":8081", "address of /healthz, /readyz and /metrics (plain HTTP)")
	certFile := fs.String("tls-cert-file", "/etc/freelens-server/tls/tls.crt", "serving certificate")
	keyFile := fs.String("tls-key-file", "/etc/freelens-server/tls/tls.key", "serving key")
	clientCerts := fs.Bool("client-certificates", false, "verify client certificates against --client-ca-file and impersonate their users (needs impersonate RBAC)")
	clientCAFile := fs.String("client-ca-file", serviceAccountCA, "the CA that signs the cluster's client certificates")
	maxAge := fs.Duration("max-connection-age", 30*time.Minute, "how long a client connection is used before the client is asked to reconnect (0 keeps connections)")
	grace := fs.Duration("connection-age-grace", time.Minute, "the least time a watch may still run on a connection past its age")
	rowsOn := fs.Bool("rows", true, "serve the shared Pods rows")
	rowsRecheck := fs.Duration("rows-access-recheck", 30*time.Second, "how often an open rows stream checks its user's access again")
	authzTTL := fs.Duration("authorization-cache-ttl", 30*time.Second, "how long token reviews and access decisions are kept")
	shutdownDelay := fs.Duration("shutdown-delay", 5*time.Second, "how long after SIGTERM the gateway only reports itself not ready, so that the Service stops sending it connections")
	shutdownTimeout := fs.Duration("shutdown-timeout", 20*time.Second, "how long the gateway then waits for requests and sessions to end before it exits")
	recorderURL := fs.String("recorder-url", "", "base URL of the recorder's history API; empty turns the timeline history off")
	recorderToken := fs.String("recorder-token-file", "/var/run/secrets/freelens-server/recorder/token", "projected ServiceAccount token for the recorder")
	_ = fs.Parse(args)

	cfg, err := clusterConfig("freelens-server-gateway")
	if err != nil {
		return err
	}
	client, err := kubernetes.NewForConfig(protobuf(cfg))
	if err != nil {
		return err
	}
	authn := auth.NewAuthenticator(client, nil, *authzTTL, *clientCerts)
	authz := auth.NewAuthorizer(client, *authzTTL, 32)

	var rows *gateway.Rows
	if *rowsOn {
		rows = gateway.NewRows(client, *rowsRecheck)
		go rows.Run(ctx)
	}
	var source *gateway.TimelineSource
	if *recorderURL != "" {
		source = gateway.NewTimelineSource(*recorderURL, *recorderToken)
	}
	gw, err := gateway.New(gateway.Config{
		Upstream: cfg, ClientCertificates: *clientCerts, MaxConnectionAge: *maxAge, ConnectionAgeGrace: *grace, Version: version,
	}, authn, authz, rows, source)
	if err != nil {
		return err
	}
	metrics.UpstreamUp.Set(1)
	go gw.RunUpstreamCheck(ctx)
	ca := ""
	if *clientCerts {
		ca = *clientCAFile
	}
	tlsConfig, err := gateway.TLSConfig(*certFile, *keyFile, ca)
	if err != nil {
		return err
	}
	ready := func() bool { return !gw.Draining() && !gw.UpstreamUnavailable() && (rows == nil || rows.Synced()) }
	probeServer := probes(*probeListen, ready, nil)
	srv := &http.Server{
		Addr:              *listen,
		Handler:           gw.Handler(),
		TLSConfig:         tlsConfig,
		ConnContext:       gw.ConnContext,
		ConnState:         gw.ConnState,
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       5 * time.Minute,
		ErrorLog:          log.New(filteredLog{}, "", 0),
	}
	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		return err
	}
	log.Printf("gateway %s listening on %s (client certificates: %v, max connection age: %s)", version, *listen, *clientCerts, *maxAge)
	err = serveGateway(ctx, srv, ln, gw, *shutdownDelay, *shutdownTimeout)
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = probeServer.Shutdown(shutdown)
	return err
}

// serveGateway serves until ctx ends, then drains: it reports itself not ready for delay, so that the
// Service stops sending it connections, ends the streams that clients restart elsewhere, and waits up
// to timeout for the requests and the sessions (exec, attach, port-forward) in flight. It returns when
// all that is done, so that the process does not exit in the middle of it.
func serveGateway(ctx context.Context, srv *http.Server, ln net.Listener, gw *gateway.Gateway, delay, timeout time.Duration) error {
	serveErr := make(chan error, 1)
	go func() {
		if srv.TLSConfig != nil {
			serveErr <- srv.ServeTLS(ln, "", "")
		} else {
			serveErr <- srv.Serve(ln)
		}
	}()
	select {
	case err := <-serveErr:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
	}
	log.Printf("gateway: draining: not ready for %s, then waiting up to %s for what is in flight", delay, timeout)
	gw.Leave()
	select {
	case <-time.After(delay):
	case err := <-serveErr:
		return err
	}
	drainCtx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	drained := make(chan struct{})
	go func() {
		gw.Drain(drainCtx)
		close(drained)
	}()
	if err := srv.Shutdown(drainCtx); err != nil {
		log.Printf("gateway: requests still running at the end of the drain: %v", err)
		_ = srv.Close()
	}
	<-drained
	return nil
}

// filteredLog drops the TLS handshake errors of probes and scanners from the server's log.
type filteredLog struct{}

func (filteredLog) Write(p []byte) (int, error) {
	if strings.Contains(string(p), "TLS handshake error") {
		return len(p), nil
	}
	return os.Stderr.Write(p)
}

func protobuf(cfg *rest.Config) *rest.Config {
	c := rest.CopyConfig(cfg)
	c.ContentType = "application/vnd.kubernetes.protobuf"
	c.AcceptContentTypes = "application/vnd.kubernetes.protobuf,application/json"
	return c
}

func runRecorder(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("recorder", flag.ExitOnError)
	listen := fs.String("listen", ":8080", "address of the history API the gateways read")
	probeListen := fs.String("probe-listen", ":8081", "address of /healthz, /readyz and /metrics")
	dataDir := fs.String("data-dir", "/data", "directory of the store")
	retention := fs.Duration("retention", 30*24*time.Hour, "how long records are kept (0 keeps them until the size limits)")
	maxEntries := fs.Uint64("max-entries", 2_000_000, "the most records kept (0 for no limit)")
	maxSize := fs.String("max-size", "2Gi", "the most bytes of records kept, a Kubernetes quantity (0 for no limit)")
	secretData := fs.Bool("secret-data", true, "read Secrets in full to tell which keys changed (values are never stored); false reads their metadata only")
	audience := fs.String("audience", "freelens-recorder", "the audience of the gateways' tokens")
	clients := fs.String("clients", "", "comma-separated usernames allowed to read the history, e.g. system:serviceaccount:<namespace>:<gateway>")
	leaseNamespace := fs.String("lease-namespace", os.Getenv("POD_NAMESPACE"), "namespace of the leader election Lease")
	leaseName := fs.String("lease-name", "freelens-server-recorder", "name of the leader election Lease")
	_ = fs.Parse(args)

	size, err := resource.ParseQuantity(*maxSize)
	if err != nil {
		return fmt.Errorf("--max-size: %w", err)
	}
	cfg, err := clusterConfig("freelens-server-recorder")
	if err != nil {
		return err
	}
	pcfg := protobuf(cfg)
	client, err := kubernetes.NewForConfig(pcfg)
	if err != nil {
		return err
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return err
	}
	md, err := metadata.NewForConfig(cfg)
	if err != nil {
		return err
	}
	allowed := map[string]bool{}
	for _, c := range strings.Split(*clients, ",") {
		if c = strings.TrimSpace(c); c != "" {
			allowed[c] = true
		}
	}

	var current atomic.Pointer[recorder.Recorder]
	ready := func() bool {
		rec := current.Load()
		if rec == nil {
			return false
		}
		select {
		case <-rec.Synced():
			return true
		default:
			return false
		}
	}
	// A leader whose store takes nothing is restarted by its liveness probe, which also releases the lease.
	healthy := func() bool {
		rec := current.Load()
		return rec == nil || !rec.WriterStalled()
	}
	probeServer := probes(*probeListen, ready, healthy)
	defer probeServer.Close()

	identity, _ := os.Hostname()
	if *leaseNamespace == "" {
		return errors.New("--lease-namespace (or POD_NAMESPACE) is not set")
	}
	lock, err := resourcelock.New(resourcelock.LeasesResourceLock, *leaseNamespace, *leaseName,
		client.CoreV1(), client.CoordinationV1(), resourcelock.ResourceLockConfig{Identity: identity})
	if err != nil {
		return err
	}
	lead := func(ctx context.Context) error {
		// The store is opened only while leading, so that a second replica on a shared
		// volume waits for the lease rather than for the file.
		st, movedTo, err := store.OpenOrReset(filepath.Join(*dataDir, "timeline.db"), time.Now())
		if err != nil {
			return err
		}
		if movedTo != "" {
			metrics.StoreResets.Inc()
		}
		defer st.Close()
		rec := recorder.New(recorder.Config{
			Retention: *retention, MaxEntries: *maxEntries, MaxBytes: uint64(size.Value()), SecretData: *secretData,
		}, client, dyn, md, st)
		current.Store(rec)
		defer current.Store(nil)
		metrics.RecorderLeader.Set(1)
		defer metrics.RecorderLeader.Set(0)
		api := &recorder.API{Recorder: rec, Authn: auth.NewAuthenticator(client, []string{*audience}, time.Minute, false), Clients: allowed}
		srv := &http.Server{Addr: *listen, Handler: api.Handler(), ReadHeaderTimeout: 10 * time.Second}
		defer srv.Close()
		apiErr := make(chan error, 1)
		go func() {
			if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				apiErr <- err
			}
		}()
		log.Printf("recorder %s leading as %s", version, identity)
		runCtx, stopRun := context.WithCancel(ctx)
		defer stopRun()
		done := make(chan error, 1)
		go func() { done <- rec.Run(runCtx) }()
		select {
		case err := <-apiErr:
			// Run has flushed what it holds before the store closes.
			stopRun()
			<-done
			return err
		case err := <-done:
			if errors.Is(err, context.Canceled) {
				return nil
			}
			return err
		}
	}
	return runElection(ctx, lock, electionTimings{LeaseDuration: 30 * time.Second, RenewDeadline: 20 * time.Second, RetryPeriod: 5 * time.Second},
		*leaseName, lead, func() { log.Printf("recorder: no longer holds the lease") })
}

func kubeconfig() (*rest.Config, error) {
	rules := clientcmd.NewDefaultClientConfigLoadingRules()
	return clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules, &clientcmd.ConfigOverrides{}).ClientConfig()
}
