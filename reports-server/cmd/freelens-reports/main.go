// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Command freelens-reports receives the bug and crash reports that Freelens sends when its user
// clicks Send, keeps them for a while, and shows them on admin pages behind a password.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"freelens-reports/internal/limit"
	"freelens-reports/internal/pow"
	"freelens-reports/internal/store"
	"freelens-reports/internal/web"
)

// version is set at build time.
var version = "dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "version" {
		fmt.Println(version)
		return
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	listen := flag.String("listen", ":8080", "address of the form, the API and the admin pages")
	metricsListen := flag.String("metrics-listen", ":9090", "address of /metrics; empty turns it off")
	dataDir := flag.String("data", "/data", "directory the reports are kept in")
	basePath := flag.String("base-path", "/bug-reports", "path everything is served under")
	difficulty := flag.Int("difficulty", 18, "leading zero bits a proof-of-work needs")
	trustProxy := flag.Bool("trust-proxy-headers", false, "take the client address from CF-Connecting-IP or X-Real-IP")
	maxAge := flag.Duration("retention", 180*24*time.Hour, "how long a report is kept")
	maxReports := flag.Int("max-reports", 2000, "most reports kept")
	maxBytes := flag.Int64("max-bytes", 512<<20, "most bytes of reports kept")
	reportsPerHour := flag.Int("reports-per-hour", 10, "reports per client and hour")
	reportsPerDay := flag.Int("reports-per-day", 30, "reports per client and day")
	reportsInTotal := flag.Int("reports-per-day-in-total", 200, "reports per day from everyone")
	flag.Parse()

	if *difficulty < 1 || *difficulty > 32 {
		return errors.New("-difficulty must be between 1 and 32")
	}
	adminUser := os.Getenv("ADMIN_USER")
	if adminUser == "" {
		adminUser = "admin"
	}
	adminPassword := os.Getenv("ADMIN_PASSWORD")
	if adminPassword == "" {
		log.Print("ADMIN_PASSWORD is not set: the admin pages are off")
	}

	now := time.Now
	reports, err := store.Open(*dataDir, store.Limits{MaxAge: *maxAge, MaxReports: *maxReports, MaxBytes: *maxBytes}, now)
	if err != nil {
		return fmt.Errorf("opening the store: %w", err)
	}
	verifier, err := pow.New(*difficulty, 10*time.Minute, 100_000, now)
	if err != nil {
		return err
	}
	clientKeys, err := limit.NewClientKeys(*trustProxy)
	if err != nil {
		return err
	}
	metrics := web.NewMetrics()
	const clients = 10_000
	handler, err := web.Handler(web.Config{
		BasePath: *basePath, AdminUser: adminUser, AdminPassword: adminPassword,
		Store: reports, Verifier: verifier, ClientKeys: clientKeys, Metrics: metrics, Now: now,
		ChallengesPerClient: limit.New(clients, now, limit.Rule{Max: 30, Window: time.Hour}),
		ReportsPerClient: limit.New(clients, now,
			limit.Rule{Max: *reportsPerHour, Window: time.Hour}, limit.Rule{Max: *reportsPerDay, Window: 24 * time.Hour}),
		LoginFailures:     limit.New(clients, now, limit.Rule{Max: 10, Window: time.Minute}),
		ChallengesInTotal: limit.New(1, now, limit.Rule{Max: 3000, Window: time.Hour}),
		ReportsInTotal:    limit.New(1, now, limit.Rule{Max: *reportsInTotal, Window: 24 * time.Hour}),
	})
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				reports.Sweep()
			}
		}
	}()

	servers := []*http.Server{{
		Addr: *listen, Handler: handler,
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10,
	}}
	if *metricsListen != "" {
		metricsMux := http.NewServeMux()
		metricsMux.Handle("GET /metrics", metrics.Handler(reports.Stats))
		servers = append(servers, &http.Server{Addr: *metricsListen, Handler: metricsMux, ReadHeaderTimeout: 10 * time.Second})
	}
	errs := make(chan error, len(servers))
	for _, server := range servers {
		go func() {
			if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
				errs <- err
			}
		}()
	}
	count, size := reports.Stats()
	log.Printf("freelens-reports %s on %s%s, %d reports (%d bytes) in %s", version, *listen, *basePath, count, size, *dataDir)

	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, server := range servers {
		server.Shutdown(shutdown)
	}
	return nil
}
