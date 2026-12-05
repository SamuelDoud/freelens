// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package metrics holds the Prometheus metrics of the gateway and the recorder.
package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
)

var Registry = prometheus.NewRegistry()

var (
	// ActiveConnections counts the open client connections of the gateway, HTTP/1.1 and HTTP/2,
	// and the upgraded ones (exec, attach, port-forward) until they end. The HPA's optional Pods
	// metric scales on it.
	ActiveConnections = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_gateway_active_connections",
		Help: "Open client connections, including upgraded ones (exec, attach, port-forward).",
	})
	ActiveWatches = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_gateway_active_watches",
		Help: "Watch requests and rows streams being served.",
	})
	Requests = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "freelens_gateway_requests_total",
		Help: "Requests served, by endpoint (api, rows, timeline) and status code.",
	}, []string{"endpoint", "code"})
	RotatedConnections = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "freelens_gateway_rotated_connections_total",
		Help: "Connections told to close because they reached their maximum age.",
	})
	RowsSubscribers = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_gateway_rows_streams",
		Help: "Open streams of the shared Pods rows.",
	})
	UpstreamUp = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_gateway_upstream_up",
		Help: "1 while the API server answers the gateway's readiness checks.",
	})
	Rows = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_gateway_rows",
		Help: "Pods in the shared rows cache.",
	})

	RecorderLeader = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_recorder_leader",
		Help: "1 while this recorder replica holds the lease and records.",
	})
	RecorderLag = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_recorder_lag_seconds",
		Help: "How long the oldest record of the last write waited to be stored.",
	})
	RecorderQueue = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_recorder_queue_records",
		Help: "Records waiting to be stored.",
	})
	RecorderRecords = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "freelens_recorder_records_total",
		Help: "Timeline records written, by kind.",
	}, []string{"kind"})
	RecorderDropped = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "freelens_recorder_dropped_records_total",
		Help: "Records dropped because the store could not keep up.",
	})
	RecorderWriteErrors = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "freelens_recorder_store_write_errors_total",
		Help: "Writes to the store that failed.",
	})
	StoreResets = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "freelens_recorder_store_resets_total",
		Help: "Times a corrupt store file was set aside and an empty one started.",
	})
	StoreEntries = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_recorder_store_entries",
		Help: "Timeline records in the store.",
	})
	StoreRecordBytes = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_recorder_store_record_bytes",
		Help: "Bytes of the timeline records in the store, which the size retention limits.",
	})
	StoreFileBytes = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "freelens_recorder_store_file_bytes",
		Help: "Size of the store's file on its volume.",
	})
)

func init() {
	Registry.MustRegister(
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
		ActiveConnections, ActiveWatches, Requests, RotatedConnections, RowsSubscribers, Rows, UpstreamUp,
		RecorderLeader, RecorderLag, RecorderQueue, RecorderRecords, RecorderDropped,
		RecorderWriteErrors, StoreResets, StoreEntries, StoreRecordBytes, StoreFileBytes,
	)
}
