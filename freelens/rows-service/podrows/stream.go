// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package podrows

import (
	"crypto/rand"
	"encoding/hex"
	"strconv"
	"sync"
	"sync/atomic"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// Filter tells whether a reader may see the rows of a namespace. It is called under the stream's
// lock, for every row of a batch, so it must be a cheap lookup.
type Filter func(namespace string) bool

// Stream holds the rows of every pod and turns their changes into batches: a snapshot at a
// sequence number, and one delta line per flush for each subscriber.
type Stream struct {
	mu      sync.Mutex
	rows    map[types.UID]*Row // current
	sent    map[types.UID]*Row // what subscribers know
	touched map[types.UID]struct{}
	nextID  uint32
	seq     uint64
	// stash holds the row the informer's transform computed, until its event arrives.
	stash map[types.UID]*Row

	subMu sync.Mutex
	subs  map[*Subscription]struct{}

	// Epoch names this stream. Sequence numbers count from one per stream, so a reader that takes
	// its snapshot from one stream and its deltas from another, as it may behind a load balancer,
	// must tell them apart.
	Epoch string

	Events, Noops, DeltaBytes, Msgs atomic.Int64
}

// Subscription is one reader of the deltas. A reader that falls behind by more than its buffer has
// Overflow closed rather than losing batches: it then loads the rows again.
type Subscription struct {
	C        chan []byte
	Overflow chan struct{}
	filter   Filter
}

func NewStream() *Stream {
	epoch := make([]byte, 8)
	_, _ = rand.Read(epoch)
	return &Stream{
		rows:    map[types.UID]*Row{},
		sent:    map[types.UID]*Row{},
		touched: map[types.UID]struct{}{},
		subs:    map[*Subscription]struct{}{},
		stash:   map[types.UID]*Row{},
		Epoch:   hex.EncodeToString(epoch),
	}
}

// Transform is the informer transform of a rows-only pod cache: the row is computed as the object
// enters the informer, and only a stub is kept. A transform must be idempotent, which
// Generation == -1 marks.
func (s *Stream) Transform(o any) (any, error) {
	p, ok := o.(*corev1.Pod)
	if !ok {
		return o, nil
	}
	if p.Generation == -1 {
		return p, nil
	}
	r := ComputeRow(p)
	s.mu.Lock()
	s.stash[p.UID] = &r
	s.mu.Unlock()
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: p.Name, Namespace: p.Namespace, UID: p.UID, ResourceVersion: p.ResourceVersion, Generation: -1}}, nil
}

func (s *Stream) Upsert(p *corev1.Pod) {
	var r Row
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, ok := s.stash[p.UID]; ok {
		r = *st
		delete(s.stash, p.UID)
	} else {
		r = ComputeRow(p)
	}
	s.Events.Add(1)
	if old, ok := s.rows[p.UID]; ok {
		r.ID = old.ID
	} else {
		s.nextID++
		r.ID = s.nextID
	}
	s.rows[p.UID] = &r
	s.touched[p.UID] = struct{}{}
}

func (s *Stream) Remove(p *corev1.Pod) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Events.Add(1)
	// The transform also computed a row for the object of the delete event: drop it.
	delete(s.stash, p.UID)
	delete(s.rows, p.UID)
	s.touched[p.UID] = struct{}{}
}

// Len is the number of current rows.
func (s *Stream) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.rows)
}

// Namespaces are the namespaces that hold at least one row the subscribers know.
func (s *Stream) Namespaces() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	seen := map[string]struct{}{}
	for _, r := range s.sent {
		seen[r.Namespace] = struct{}{}
	}
	out := make([]string, 0, len(seen))
	for ns := range seen {
		out = append(out, ns)
	}
	return out
}

// item is one part of a batch, kept with its namespace so that a filtered reader gets only its own.
type item struct {
	namespace string
	json      []byte
}

type batch struct{ adds, changes, deletes []item }

func (b *batch) encode(seq uint64, filter Filter) []byte {
	msg := []byte(`{"s":` + strconv.FormatUint(seq, 10) + `,"a":[`)
	msg = appendItems(msg, b.adds, filter)
	msg = append(msg, `],"c":[`...)
	msg = appendItems(msg, b.changes, filter)
	msg = append(msg, `],"d":[`...)
	msg = appendItems(msg, b.deletes, filter)
	return append(msg, "]}\n"...)
}

func appendItems(b []byte, items []item, filter Filter) []byte {
	first := true
	for _, it := range items {
		if filter != nil && !filter(it.namespace) {
			continue
		}
		if !first {
			b = append(b, ',')
		}
		first = false
		b = append(b, it.json...)
	}
	return b
}

// Flush turns the touched set into one delta batch and sends it to every subscriber. A filtered
// subscriber gets every batch too, empty when none of its rows changed, so that its sequence has no
// gaps.
func (s *Stream) Flush() {
	s.mu.Lock()
	if len(s.touched) == 0 {
		s.mu.Unlock()
		return
	}
	var b batch
	for uid := range s.touched {
		cur, now := s.rows[uid]
		old, was := s.sent[uid]
		switch {
		case now && !was:
			b.adds = append(b.adds, item{cur.Namespace, cur.JSON(nil)})
			s.sent[uid] = cur
		case !now && was:
			b.deletes = append(b.deletes, item{old.Namespace, strconv.AppendUint(nil, uint64(old.ID), 10)})
			delete(s.sent, uid)
		case now && was:
			idx := diffCols(old, cur)
			if len(idx) == 0 {
				s.Noops.Add(1)
				continue
			}
			chg := []byte{'['}
			chg = strconv.AppendUint(chg, uint64(cur.ID), 10)
			for _, i := range idx {
				chg = append(chg, ',')
				chg = strconv.AppendInt(chg, int64(i), 10)
				chg = append(chg, ',')
				chg = cur.cell(chg, i)
			}
			chg = append(chg, ']')
			b.changes = append(b.changes, item{cur.Namespace, chg})
			s.sent[uid] = cur
		}
	}
	s.touched = map[types.UID]struct{}{}
	if len(b.adds)+len(b.changes)+len(b.deletes) == 0 {
		s.mu.Unlock()
		return
	}
	s.seq++
	seq := s.seq
	// Sent while the stream's lock is held, so that a snapshot taken meanwhile is never newer than
	// the batches a subscriber has been given.
	s.subMu.Lock()
	var all []byte
	for sub := range s.subs {
		var msg []byte
		if sub.filter == nil {
			if all == nil {
				all = b.encode(seq, nil)
				s.Msgs.Add(1)
				s.DeltaBytes.Add(int64(len(all)))
			}
			msg = all
		} else {
			msg = b.encode(seq, sub.filter)
		}
		select {
		case sub.C <- msg:
		default:
			delete(s.subs, sub)
			close(sub.Overflow)
		}
	}
	s.subMu.Unlock()
	s.mu.Unlock()
}

// Subscribe adds a reader of the deltas: of every row, or with a filter of those of the namespaces
// it allows.
func (s *Stream) Subscribe(filter Filter, buffer int) *Subscription {
	sub := &Subscription{C: make(chan []byte, buffer), Overflow: make(chan struct{}), filter: filter}
	s.subMu.Lock()
	s.subs[sub] = struct{}{}
	s.subMu.Unlock()
	return sub
}

func (s *Stream) Unsubscribe(sub *Subscription) {
	s.subMu.Lock()
	delete(s.subs, sub)
	s.subMu.Unlock()
}

// Subscribers is the number of readers of the deltas.
func (s *Stream) Subscribers() int {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	return len(s.subs)
}

// SnapshotJSON is the rows as the subscribers know them, at the sequence number of the last batch
// sent: the current rows could hold a change that no batch has carried yet, and a pod that appeared
// and went between two flushes would stay in a reader's table, as no batch would delete it.
func (s *Stream) SnapshotJSON(filter Filter) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	b := make([]byte, 0, len(s.sent)*220)
	b = append(b, `{"seq":`...)
	b = strconv.AppendUint(b, s.seq, 10)
	b = append(b, `,"cols":[`...)
	for i, c := range columnNames {
		if i > 0 {
			b = append(b, ',')
		}
		b = appendStr(b, c)
	}
	b = append(b, `],"rows":[`...)
	first := true
	for _, r := range s.sent {
		if filter != nil && !filter(r.Namespace) {
			continue
		}
		if !first {
			b = append(b, ',')
		}
		first = false
		b = r.JSON(b)
	}
	return append(b, "]}"...)
}
