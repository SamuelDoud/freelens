// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package web

import (
	"fmt"
	"net/http"
	"sort"
	"sync"
	"sync/atomic"
)

// Metrics counts what the receiver did, in the Prometheus text format. A handful of counters do
// not need a client library.
type Metrics struct {
	Accepted   atomic.Int64
	Challenges atomic.Int64

	mu       sync.Mutex
	rejected map[string]int64
}

func NewMetrics() *Metrics { return &Metrics{rejected: map[string]int64{}} }

func (m *Metrics) Reject(reason string) {
	m.mu.Lock()
	m.rejected[reason]++
	m.mu.Unlock()
}

// Handler serves the metrics, with the store's count and size read when scraped.
func (m *Metrics) Handler(stats func() (int, int64)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		count, size := stats()
		fmt.Fprintf(w, "# HELP freelens_reports_accepted_total Reports stored.\n# TYPE freelens_reports_accepted_total counter\nfreelens_reports_accepted_total %d\n", m.Accepted.Load())
		fmt.Fprintf(w, "# HELP freelens_reports_challenges_total Proof-of-work challenges issued.\n# TYPE freelens_reports_challenges_total counter\nfreelens_reports_challenges_total %d\n", m.Challenges.Load())
		fmt.Fprintf(w, "# HELP freelens_reports_rejected_total Requests refused, by reason.\n# TYPE freelens_reports_rejected_total counter\n")
		m.mu.Lock()
		reasons := make([]string, 0, len(m.rejected))
		for reason := range m.rejected {
			reasons = append(reasons, reason)
		}
		sort.Strings(reasons)
		for _, reason := range reasons {
			fmt.Fprintf(w, "freelens_reports_rejected_total{reason=%q} %d\n", reason, m.rejected[reason])
		}
		m.mu.Unlock()
		fmt.Fprintf(w, "# HELP freelens_reports_stored Reports kept.\n# TYPE freelens_reports_stored gauge\nfreelens_reports_stored %d\n", count)
		fmt.Fprintf(w, "# HELP freelens_reports_stored_bytes Size of the reports kept.\n# TYPE freelens_reports_stored_bytes gauge\nfreelens_reports_stored_bytes %d\n", size)
	})
}
