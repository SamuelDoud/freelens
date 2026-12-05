// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package store keeps the recorder's timeline records and the last state it saw of each object in
// one bbolt file.
package store

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"

	"freelens-server/internal/timeline"
)

var (
	// entries: time key (nanoseconds, then a sequence number, both big-endian) → record JSON.
	entriesBucket = []byte("entries")
	// ids: entry id → time key, so that an entry recorded again replaces the one it had.
	idsBucket = []byte("ids")
	// namespaces: namespace \0 time key, for queries of one namespace.
	namespacesBucket = []byte("namespaces")
	// objects: namespace \0 name \0 time key, for queries of one object.
	objectsBucket = []byte("objects")
	// state: the recorder's own key → the last state it saw of an object.
	stateBucket = []byte("state")
	metaBucket  = []byte("meta")

	seqKey   = []byte("seq")
	bytesKey = []byte("bytes")
	countKey = []byte("count")
)

// maxScanned bounds the records one query reads, so that a query whose filter matches little
// cannot read the whole store. The caller continues from the page's cursor.
const maxScanned = 50_000

type Store struct {
	db   *bolt.DB
	path string
}

// StateOp sets the state under Key, or deletes it when Value is nil.
type StateOp struct {
	Key   string
	Value []byte
}

// lockTimeout is how long opening the file waits for another process that holds it.
var lockTimeout = 10 * time.Second

func Open(path string) (*Store, error) {
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: lockTimeout})
	if err != nil {
		return nil, fmt.Errorf("opening %s: %w", path, err)
	}
	err = db.Update(func(tx *bolt.Tx) error {
		for _, b := range [][]byte{entriesBucket, idsBucket, namespacesBucket, objectsBucket, stateBucket, metaBucket} {
			if _, err := tx.CreateBucketIfNotExists(b); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db, path: path}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func timeKey(t time.Time, seq uint64) []byte {
	k := make([]byte, 16)
	binary.BigEndian.PutUint64(k, uint64(t.UnixNano()))
	binary.BigEndian.PutUint64(k[8:], seq)
	return k
}

func timeOfKey(k []byte) time.Time { return time.Unix(0, int64(binary.BigEndian.Uint64(k[:8]))) }

func nsIndexKey(ns string, tk []byte) []byte {
	return append(append([]byte(ns), 0), tk...)
}

func objectIndexKey(ns, name string, tk []byte) []byte {
	return append(append(append(append([]byte(ns), 0), name...), 0), tk...)
}

func getUint(b *bolt.Bucket, k []byte) uint64 {
	if v := b.Get(k); len(v) == 8 {
		return binary.BigEndian.Uint64(v)
	}
	return 0
}

func putUint(b *bolt.Bucket, k []byte, v uint64) error {
	buf := make([]byte, 8)
	binary.BigEndian.PutUint64(buf, v)
	return b.Put(k, buf)
}

type txBuckets struct {
	entries, ids, namespaces, objects, state, meta *bolt.Bucket
}

// entriesFillPercent is how full bbolt leaves a page of records when it splits one (its default is 0.5).
const entriesFillPercent = 0.9

func buckets(tx *bolt.Tx) txBuckets {
	entries := tx.Bucket(entriesBucket)
	// Keys start with the time, so records arrive at the end and leave from the start: a page that
	// is split half full is never filled, and the file would hold twice what the records need.
	entries.FillPercent = entriesFillPercent
	return txBuckets{
		entries: entries, ids: tx.Bucket(idsBucket), namespaces: tx.Bucket(namespacesBucket),
		objects: tx.Bucket(objectsBucket), state: tx.Bucket(stateBucket), meta: tx.Bucket(metaBucket),
	}
}

// remove deletes the record at key tk with its indexes, and returns its size.
func (b txBuckets) remove(tk []byte) (int, error) {
	v := b.entries.Get(tk)
	if v == nil {
		return 0, nil
	}
	var r timeline.Record
	if err := json.Unmarshal(v, &r); err == nil {
		o := r.Entry.Object
		if err := b.namespaces.Delete(nsIndexKey(o.Namespace, tk)); err != nil {
			return 0, err
		}
		if err := b.objects.Delete(objectIndexKey(o.Namespace, o.Name, tk)); err != nil {
			return 0, err
		}
		if cur := b.ids.Get([]byte(r.Entry.ID)); bytes.Equal(cur, tk) {
			if err := b.ids.Delete([]byte(r.Entry.ID)); err != nil {
				return 0, err
			}
		}
	}
	return len(v), b.entries.Delete(tk)
}

// Apply writes records and state changes in one transaction. A record whose id the store holds
// replaces it.
func (s *Store) Apply(records []timeline.Record, state []StateOp) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		b := buckets(tx)
		seq := getUint(b.meta, seqKey)
		size := getUint(b.meta, bytesKey)
		count := getUint(b.meta, countKey)
		for _, r := range records {
			v, err := json.Marshal(r)
			if err != nil {
				return err
			}
			id := []byte(r.Entry.ID)
			if old := b.ids.Get(id); old != nil {
				oldKey := append([]byte(nil), old...)
				n, err := b.remove(oldKey)
				if err != nil {
					return err
				}
				if n > 0 {
					size -= uint64(n)
					count--
				}
			}
			seq++
			tk := timeKey(r.Entry.Time, seq)
			o := r.Entry.Object
			if err := b.entries.Put(tk, v); err != nil {
				return err
			}
			if err := b.ids.Put(id, tk); err != nil {
				return err
			}
			if err := b.namespaces.Put(nsIndexKey(o.Namespace, tk), nil); err != nil {
				return err
			}
			if err := b.objects.Put(objectIndexKey(o.Namespace, o.Name, tk), nil); err != nil {
				return err
			}
			size += uint64(len(v))
			count++
		}
		for _, op := range state {
			var err error
			if op.Value == nil {
				err = b.state.Delete([]byte(op.Key))
			} else {
				err = b.state.Put([]byte(op.Key), op.Value)
			}
			if err != nil {
				return err
			}
		}
		if err := putUint(b.meta, seqKey, seq); err != nil {
			return err
		}
		if err := putUint(b.meta, bytesKey, size); err != nil {
			return err
		}
		return putUint(b.meta, countKey, count)
	})
}

// HasEntry is whether the store holds a record under this id.
func (s *Store) HasEntry(id string) bool {
	found := false
	_ = s.db.View(func(tx *bolt.Tx) error {
		found = tx.Bucket(idsBucket).Get([]byte(id)) != nil
		return nil
	})
	return found
}

// State is the state saved under key, or nil.
func (s *Store) State(key string) []byte {
	var out []byte
	_ = s.db.View(func(tx *bolt.Tx) error {
		if v := tx.Bucket(stateBucket).Get([]byte(key)); v != nil {
			out = append([]byte(nil), v...)
		}
		return nil
	})
	return out
}

// ForEachState calls fn for every state whose key starts with prefix.
func (s *Store) ForEachState(prefix string, fn func(key string, value []byte)) error {
	return s.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(stateBucket).Cursor()
		p := []byte(prefix)
		for k, v := c.Seek(p); k != nil && bytes.HasPrefix(k, p); k, v = c.Next() {
			fn(string(k), append([]byte(nil), v...))
		}
		return nil
	})
}

// scanDesc calls fn for the keys with prefix that sort below prefix+upper, newest first, until fn
// returns false.
func scanDesc(c *bolt.Cursor, prefix, upper []byte, fn func(k, v []byte) bool) {
	start := append(append([]byte(nil), prefix...), upper...)
	k, v := c.Seek(start)
	if k == nil {
		k, v = c.Last()
	} else {
		k, v = c.Prev()
	}
	for ; k != nil && bytes.HasPrefix(k, prefix); k, v = c.Prev() {
		if !fn(k, v) {
			return
		}
	}
}

// Query answers newest first. The page holds at most q.Limit records and carries a cursor when more
// may follow.
func (s *Store) Query(q timeline.Query) (timeline.Page, error) {
	var page timeline.Page
	if q.Limit <= 0 {
		q.Limit = 200
	}
	upper := timeKey(time.Unix(0, 1<<63-1), 0)
	if !q.Until.IsZero() {
		upper = timeKey(q.Until.Add(time.Nanosecond), 0)
	}
	if q.Before != "" {
		before, err := hex.DecodeString(q.Before)
		if err != nil || len(before) != 16 {
			return page, errors.New("invalid cursor")
		}
		if bytes.Compare(before, upper) < 0 {
			upper = before
		}
	}
	err := s.db.View(func(tx *bolt.Tx) error {
		b := buckets(tx)
		if first, _ := b.entries.Cursor().First(); first != nil {
			oldest := timeOfKey(first)
			page.Oldest = &oldest
		}
		scanned := 0
		var last []byte
		visit := func(tk, v []byte) bool {
			if !q.Since.IsZero() && timeOfKey(tk).Before(q.Since) {
				return false
			}
			scanned++
			last = append(last[:0], tk...)
			var r timeline.Record
			if err := json.Unmarshal(v, &r); err == nil && matches(r.Entry, q) {
				page.Records = append(page.Records, r)
			}
			if len(page.Records) >= q.Limit || scanned >= maxScanned {
				page.Next = hex.EncodeToString(last)
				return false
			}
			return true
		}
		byIndex := func(k, _ []byte) bool {
			tk := k[len(k)-16:]
			v := b.entries.Get(tk)
			if v == nil {
				return true
			}
			return visit(tk, v)
		}
		switch {
		case q.Name != "" && q.Namespace != "":
			prefix := append(append(append([]byte(q.Namespace), 0), q.Name...), 0)
			scanDesc(b.objects.Cursor(), prefix, upper, byIndex)
		case q.Namespace != "":
			scanDesc(b.namespaces.Cursor(), append([]byte(q.Namespace), 0), upper, byIndex)
		default:
			scanDesc(b.entries.Cursor(), nil, upper, visit)
		}
		return nil
	})
	return page, err
}

func matches(e timeline.Entry, q timeline.Query) bool {
	if q.Namespace != "" && e.Object.Namespace != q.Namespace {
		return false
	}
	if q.Name != "" && e.Object.Name != q.Name {
		return false
	}
	return q.ObjectKind == "" || strings.EqualFold(e.Object.Kind, q.ObjectKind)
}

// Prune deletes the records older than maxAge, then the oldest ones while the store holds more than
// maxEntries records or maxBytes of them. A limit of zero does not apply.
func (s *Store) Prune(now time.Time, maxAge time.Duration, maxEntries uint64, maxBytes uint64) (int, error) {
	removed := 0
	// In batches, so that one transaction never holds a large part of the store.
	for {
		n, more, err := s.pruneBatch(now, maxAge, maxEntries, maxBytes, 5000)
		removed += n
		if err != nil || !more {
			return removed, err
		}
	}
}

func (s *Store) pruneBatch(now time.Time, maxAge time.Duration, maxEntries, maxBytes uint64, batch int) (int, bool, error) {
	removed := 0
	more := false
	err := s.db.Update(func(tx *bolt.Tx) error {
		b := buckets(tx)
		size := getUint(b.meta, bytesKey)
		count := getUint(b.meta, countKey)
		c := b.entries.Cursor()
		for k, _ := c.First(); k != nil; k, _ = c.First() {
			tooOld := maxAge > 0 && now.Sub(timeOfKey(k)) > maxAge
			tooMany := maxEntries > 0 && count > maxEntries
			tooBig := maxBytes > 0 && size > maxBytes
			if !tooOld && !tooMany && !tooBig {
				break
			}
			if removed >= batch {
				more = true
				break
			}
			n, err := b.remove(append([]byte(nil), k...))
			if err != nil {
				return err
			}
			size -= uint64(n)
			count--
			removed++
		}
		if err := putUint(b.meta, bytesKey, size); err != nil {
			return err
		}
		return putUint(b.meta, countKey, count)
	})
	return removed, more, err
}

// Stats are the number of records, their bytes, and the size of the file.
func (s *Store) Stats() (entries, recordBytes uint64, fileBytes int64) {
	_ = s.db.View(func(tx *bolt.Tx) error {
		m := tx.Bucket(metaBucket)
		entries, recordBytes = getUint(m, countKey), getUint(m, bytesKey)
		return nil
	})
	if fi, err := os.Stat(s.path); err == nil {
		fileBytes = fi.Size()
	}
	return
}
