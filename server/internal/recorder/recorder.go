// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package recorder watches the cluster for what the timeline needs and keeps it longer than the
// cluster does: workload rollouts and scales, configuration changes, Helm revisions, restarts and
// OOM kills, node conditions, warning Events compacted, and Freelens change records.
package recorder

import (
	"context"
	"encoding/json"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/metadata"
	"k8s.io/client-go/tools/cache"

	"freelens-server/internal/metrics"
	"freelens-server/internal/store"
	"freelens-server/internal/timeline"
)

type Config struct {
	// Retention bounds the history by age, MaxEntries and MaxBytes by size; zero does not bound.
	Retention  time.Duration
	MaxEntries uint64
	MaxBytes   uint64
	// SecretData: the recorder reads Secrets in full, to tell which keys changed. Without it, it
	// reads only their metadata and records Helm revisions and Secrets created and deleted.
	SecretData bool
	// QueueSize bounds the records waiting for the store (default 20000). Past it, records are
	// dropped and counted, so that a store that cannot keep up never grows the recorder's memory.
	QueueSize int
	// PruneMinInterval is the least time between two prunes (default 10 s): a store over its size
	// limit is pruned as soon as the writer sees it, but not more often than this.
	PruneMinInterval time.Duration
}

const (
	defaultQueueSize        = 20_000
	defaultPruneMinInterval = 10 * time.Second
)

// recordWait is how long a record waits for room in a full queue before it is dropped. The state of
// an object is never dropped: it waits for room, which slows the informers down.
const recordWait = time.Second

type op struct {
	record *timeline.Record
	state  *store.StateOp
	queued time.Time
}

type Recorder struct {
	cfg      Config
	client   kubernetes.Interface
	dynamic  dynamic.Interface
	metadata metadata.Interface
	store    *store.Store
	queue    chan op
	// done is closed when Run ends, which releases whatever waits for room in the queue.
	done <-chan struct{}
	// lastDropLog is when a dropped record was last logged, in Unix nanoseconds.
	lastDropLog atomic.Int64

	// mu serialises the handlers of every informer: some of them read and change the snapshots of
	// another informer's objects.
	mu sync.Mutex
	// lastAlive is when the recorder last ran, as the store says when it starts: an object created
	// after it and before the informers' first list was created while the recorder was down.
	lastAlive time.Time
	// seen are the objects the informers' first lists found, by state key, to find the ones deleted
	// while the recorder was down. Dropped once every informer has synced.
	seen map[string]struct{}
	// handlerSyncs say when each informer's handlers have processed its first list: the informer's own
	// HasSynced is true while they are still working through it.
	handlerSyncs []cache.InformerSynced

	workloads map[string]cache.SharedIndexInformer
	revisions cache.SharedIndexInformer
	hpas      cache.SharedIndexInformer
	events    *eventGroups
	informers []cache.SharedIndexInformer
	synced    chan struct{}
	// pruneNow asks the prune loop to run now, as the writer finds the store over a size limit.
	pruneNow chan struct{}

	// flushedAt is when the writer last had nothing to do or stored what it held, in Unix nanoseconds.
	flushedAt atomic.Int64
}

func New(cfg Config, client kubernetes.Interface, dyn dynamic.Interface, md metadata.Interface, st *store.Store) *Recorder {
	if cfg.QueueSize <= 0 {
		cfg.QueueSize = defaultQueueSize
	}
	if cfg.PruneMinInterval <= 0 {
		cfg.PruneMinInterval = defaultPruneMinInterval
	}
	return &Recorder{
		cfg: cfg, client: client, dynamic: dyn, metadata: md, store: st,
		queue:     make(chan op, cfg.QueueSize),
		seen:      map[string]struct{}{},
		workloads: map[string]cache.SharedIndexInformer{},
		events:    newEventGroups(50_000),
		synced:    make(chan struct{}),
		pruneNow:  make(chan struct{}, 1),
	}
}

const lastAliveKey = "meta/lastAlive"

// Synced is closed once every informer has listed its objects.
func (r *Recorder) Synced() <-chan struct{} { return r.synced }

// Run records until ctx ends.
func (r *Recorder) Run(ctx context.Context) error {
	if b := r.store.State(lastAliveKey); b != nil {
		_ = r.lastAlive.UnmarshalText(b)
	}
	r.done = ctx.Done()
	r.setupInformers()
	writerDone := r.startWriter(ctx)
	// The store belongs to the caller, who closes it after Run returns: the writer's final flush
	// has to be done by then.
	defer func() { <-writerDone }()
	go r.pruneLoop(ctx)
	for _, inf := range r.informers {
		go inf.Run(ctx.Done())
	}
	go r.watchChangeRecords(ctx)
	if !r.waitSynced(ctx) {
		return ctx.Err()
	}
	r.sweepDeleted()
	close(r.synced)
	log.Printf("recorder: synced")
	<-ctx.Done()
	return nil
}

// waitSynced waits until every informer's handlers have seen the first list: only then is it known
// which objects the cluster still has.
func (r *Recorder) waitSynced(ctx context.Context) bool {
	return cache.WaitForCacheSync(ctx.Done(), r.handlerSyncs...)
}

// stalledAfter is how long the writer may go without storing anything while work waits before the
// recorder reports itself unhealthy.
const stalledAfter = 2 * time.Minute

// startWriter runs the write loop and returns what closes once it has stored its last batch.
func (r *Recorder) startWriter(ctx context.Context) <-chan struct{} {
	r.flushedAt.Store(time.Now().UnixNano())
	done := make(chan struct{})
	go func() {
		defer close(done)
		r.writeLoop(ctx)
	}()
	return done
}

// WriterStalled is whether the store has taken nothing for a long while although records wait: a
// disk that cannot be written, or a transaction that does not end.
func (r *Recorder) WriterStalled() bool {
	return time.Since(time.Unix(0, r.flushedAt.Load())) > stalledAfter
}

// emit queues a record for the store, and drops it when the store has not made room within a
// second.
func (r *Recorder) emit(rec timeline.Record) {
	if rec.Entry.Source == "" {
		rec.Entry.Source = "server"
	}
	// What the cluster still shows from before the retention (a pod's last termination, an old Helm
	// revision) is not recorded again only to be pruned.
	if r.cfg.Retention > 0 && time.Since(rec.Entry.Time) > r.cfg.Retention {
		return
	}
	o := op{record: &rec, queued: time.Now()}
	select {
	case r.queue <- o:
		return
	default:
	}
	timer := time.NewTimer(recordWait)
	defer timer.Stop()
	select {
	case r.queue <- o:
	case <-timer.C:
		r.dropped()
	case <-r.done:
	}
}

// dropped counts a record the queue had no room for, and says so in the log once a minute.
func (r *Recorder) dropped() {
	metrics.RecorderDropped.Inc()
	now := time.Now().UnixNano()
	if last := r.lastDropLog.Load(); now-last > int64(time.Minute) && r.lastDropLog.CompareAndSwap(last, now) {
		log.Printf("recorder: the store does not keep up: records are being dropped")
	}
}

// saveState queues the state of an object, or its deletion, and waits for room: losing it would
// make the next restart record the object's changes twice or miss them.
func (r *Recorder) saveState(key string, value []byte) {
	select {
	case r.queue <- op{state: &store.StateOp{Key: key, Value: value}, queued: time.Now()}:
	case <-r.done:
	}
}

// writeLoop stores what was queued, in one transaction a second at most, keeping only the last
// version of a record recorded several times meanwhile (a repeating Event).
func (r *Recorder) writeLoop(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var records []timeline.Record
	var states []store.StateOp
	index := map[string]int{}
	var oldest time.Time
	lastAliveWritten := time.Time{}
	gaugesAt := time.Time{}
	flush := func() {
		if time.Since(lastAliveWritten) > time.Minute {
			now, _ := time.Now().MarshalText()
			states = append(states, store.StateOp{Key: lastAliveKey, Value: now})
			lastAliveWritten = time.Now()
		}
		if len(records) == 0 && len(states) == 0 {
			r.flushedAt.Store(time.Now().UnixNano())
			return
		}
		if err := r.store.Apply(records, states); err != nil {
			r.writeFailed(err, len(records))
		} else {
			r.flushedAt.Store(time.Now().UnixNano())
			if time.Since(gaugesAt) >= time.Second {
				r.updateStoreGauges()
				r.pruneIfOverALimit()
				gaugesAt = time.Now()
			}
			for _, rec := range records {
				metrics.RecorderRecords.WithLabelValues(rec.Entry.Kind).Inc()
			}
		}
		if !oldest.IsZero() {
			metrics.RecorderLag.Set(time.Since(oldest).Seconds())
		}
		records, states, oldest = records[:0], states[:0], time.Time{}
		clear(index)
	}
	take := func(o op) {
		if oldest.IsZero() {
			oldest = o.queued
		}
		if o.record != nil {
			if i, ok := index[o.record.Entry.ID]; ok {
				records[i] = *o.record
			} else {
				index[o.record.Entry.ID] = len(records)
				records = append(records, *o.record)
			}
		}
		if o.state != nil {
			states = append(states, *o.state)
		}
		if len(records)+len(states) >= 2000 {
			flush()
		}
	}
	for {
		select {
		case <-ctx.Done():
			// What is queued is stored too: the process is about to exit.
			for {
				select {
				case o := <-r.queue:
					take(o)
					continue
				default:
				}
				break
			}
			flush()
			return
		case o := <-r.queue:
			take(o)
		case <-tick.C:
			metrics.RecorderQueue.Set(float64(len(r.queue)))
			flush()
		}
	}
}

// pruneLoop prunes every five minutes, and as soon as the writer sees the store over a limit, but
// not more often than PruneMinInterval.
func (r *Recorder) pruneLoop(ctx context.Context) {
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for {
		r.prune()
		last := time.Now()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-r.pruneNow:
			if wait := r.cfg.PruneMinInterval - time.Since(last); wait > 0 {
				select {
				case <-ctx.Done():
					return
				case <-time.After(wait):
				}
			}
		}
	}
}

// pruneIfOverALimit asks the prune loop to run now when the store holds more than its size limits.
func (r *Recorder) pruneIfOverALimit() {
	entries, recordBytes, _ := r.store.Stats()
	if (r.cfg.MaxBytes > 0 && recordBytes > r.cfg.MaxBytes) || (r.cfg.MaxEntries > 0 && entries > r.cfg.MaxEntries) {
		select {
		case r.pruneNow <- struct{}{}:
		default:
		}
	}
}

func (r *Recorder) prune() {
	n, err := r.store.Prune(time.Now(), r.cfg.Retention, r.cfg.MaxEntries, r.cfg.MaxBytes)
	if err != nil {
		log.Printf("recorder: pruning: %v", err)
	} else if n > 0 {
		log.Printf("recorder: pruned %d records", n)
	}
	r.updateStoreGauges()
}

// updateStoreGauges publishes what the store holds. The writer does it after a write, at most once a
// second, so that the gauges follow the store rather than the last prune.
func (r *Recorder) updateStoreGauges() {
	entries, recordBytes, fileBytes := r.store.Stats()
	metrics.StoreEntries.Set(float64(entries))
	metrics.StoreRecordBytes.Set(float64(recordBytes))
	metrics.StoreFileBytes.Set(float64(fileBytes))
}

// handlers wraps the functions of a kind into informer handlers that run one at a time.
type handlers struct {
	add    func(obj any, initial bool)
	update func(old, obj any)
	delete func(obj any)
}

func (r *Recorder) newInformer(lw cache.ListerWatcher, example runtime.Object, transform cache.TransformFunc, h handlers) cache.SharedIndexInformer {
	inf := cache.NewSharedIndexInformer(lw, example, 0, cache.Indexers{})
	_ = inf.SetTransform(transform)
	reg, _ := inf.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: func(obj any, initial bool) {
			r.mu.Lock()
			defer r.mu.Unlock()
			h.add(obj, initial)
		},
		UpdateFunc: func(old, obj any) {
			if h.update == nil {
				return
			}
			r.mu.Lock()
			defer r.mu.Unlock()
			h.update(old, obj)
		},
		DeleteFunc: func(obj any) {
			if t, ok := obj.(cache.DeletedFinalStateUnknown); ok {
				obj = t.Obj
			}
			if h.delete == nil {
				return
			}
			r.mu.Lock()
			defer r.mu.Unlock()
			h.delete(obj)
		},
	})
	r.informers = append(r.informers, inf)
	r.handlerSyncs = append(r.handlerSyncs, reg.HasSynced)
	return inf
}

func stateKey(kind string, uid types.UID) string { return "obj/" + kind + "/" + string(uid) }

// loadSaved is the state the store kept of an object, or nil.
func (r *Recorder) loadSaved(key string) *saved {
	b := r.store.State(key)
	if b == nil {
		return nil
	}
	var s saved
	if json.Unmarshal(b, &s) != nil {
		return nil
	}
	return &s
}

// sweepBatch is how many deletions one transaction of the sweep writes.
const sweepBatch = 2000

// sweepDeleted records the objects the store knew that the first lists no longer found. It runs once
// every informer's handlers have processed the first list. It writes straight to the store, in
// batches, as a cluster can have thousands of them, and skips a deletion the store has recorded
// already, so that a restart does not date it again.
func (r *Recorder) sweepDeleted() {
	type candidate struct {
		key   string
		saved saved
	}
	var gone []candidate
	r.mu.Lock()
	_ = r.store.ForEachState("obj/", func(key string, value []byte) {
		if _, ok := r.seen[key]; ok {
			return
		}
		var s saved
		if json.Unmarshal(value, &s) == nil {
			gone = append(gone, candidate{key, s})
		}
	})
	r.seen = nil
	r.mu.Unlock()

	now := time.Now()
	between := "while the recorder was not running"
	if !r.lastAlive.IsZero() {
		between = "between " + r.lastAlive.UTC().Format(time.RFC3339) + " and " + now.UTC().Format(time.RFC3339)
	}
	var records []timeline.Record
	var states []store.StateOp
	write := func() {
		if len(states) == 0 {
			return
		}
		if err := r.store.Apply(records, states); err != nil {
			r.writeFailed(err, len(records))
		}
		records, states = records[:0], states[:0]
	}
	for _, c := range gone {
		states = append(states, store.StateOp{Key: c.key})
		spec, uid := kindOfKey(c.key)
		if spec != nil && !r.store.HasEntry("deleted:"+uid) {
			obj := spec.object(c.saved.Namespace, c.saved.Name, uid)
			records = append(records, timeline.Record{
				Entry: timeline.Entry{
					ID: "deleted:" + uid, Time: now, Kind: timeline.KindDeleted, Severity: timeline.Info, Object: obj,
					Source:  "server",
					Summary: spec.Kind + " " + describe(obj) + " deleted",
					Detail:  "deleted " + between,
				},
				Access: spec.access(c.saved.Namespace),
			})
		}
		if len(states) >= sweepBatch {
			write()
		}
	}
	write()
	r.updateStoreGauges()
	r.pruneIfOverALimit()
}

// writeFailed counts and logs a failed write to the store.
func (r *Recorder) writeFailed(err error, records int) {
	metrics.RecorderDropped.Add(float64(records))
	metrics.RecorderWriteErrors.Inc()
	log.Printf("recorder: storing %d records: %v", records, err)
}
