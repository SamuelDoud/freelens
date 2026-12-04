// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package podrows

import "net/http"

// EpochHeader carries the stream's epoch on the snapshot and on the deltas, so that a reader can
// tell when the two came from different streams.
const EpochHeader = "X-Freelens-Rows-Epoch"

// subscriberBuffer is how many batches a reader may fall behind before its stream is ended.
const subscriberBuffer = 256

// ServeSnapshot answers `/rows`: the rows the filter allows, at the sequence number of the last
// batch sent.
func ServeSnapshot(w http.ResponseWriter, s *Stream, filter Filter) {
	b := s.SnapshotJSON(filter)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set(EpochHeader, s.Epoch)
	_, _ = w.Write(b)
}

// WatchEnd says why a `/rows/watch` stream ended.
type WatchEnd int

const (
	EndedByClient WatchEnd = iota
	// EndedBehind: the reader fell behind by more than its buffer.
	EndedBehind
	// EndedByServer: the server closed the stream, for the reader to load the rows again.
	EndedByServer
)

// ServeWatch answers `/rows/watch`: one line of JSON per batch, until the client goes, the reader
// falls behind, or stop is closed.
func ServeWatch(w http.ResponseWriter, r *http.Request, s *Stream, filter Filter, stop <-chan struct{}) WatchEnd {
	sub := s.Subscribe(filter, subscriberBuffer)
	defer s.Unsubscribe(sub)
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set(EpochHeader, s.Epoch)
	// The controller reaches the flusher of a writer that wraps another one.
	rc := http.NewResponseController(w)
	w.WriteHeader(http.StatusOK)
	_ = rc.Flush()
	for {
		select {
		case m := <-sub.C:
			if _, err := w.Write(m); err != nil {
				return EndedByClient
			}
			_ = rc.Flush()
		case <-sub.Overflow:
			return EndedBehind
		case <-stop:
			return EndedByServer
		case <-r.Context().Done():
			return EndedByClient
		}
	}
}
