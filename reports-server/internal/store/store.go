// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package store keeps each report as a JSON file, <dir>/reports/<yyyy>/<mm>/<id>.json, with an
// index in memory that is rebuilt from the files at start. It removes the oldest reports when
// they are older than the retention or exceed the count or size limits.
package store

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"freelens-reports/internal/report"
)

var ErrFull = errors.New("the store is full")
var ErrNotFound = errors.New("no such report")

var idPattern = regexp.MustCompile(`^R-[0-9A-HJKMNP-TV-Z]{6}$`)

// Limits bound what the store keeps.
type Limits struct {
	MaxAge     time.Duration
	MaxReports int
	MaxBytes   int64
}

// Meta is what the index holds of a report.
type Meta struct {
	ID         string
	ReceivedAt time.Time
	Kind       string
	Source     string
	Version    string
	OS         string
	Summary    string
	Size       int64
}

type Store struct {
	dir    string
	limits Limits
	now    func() time.Time

	mu    sync.RWMutex
	index []Meta // oldest first
	bytes int64
}

// Open reads the index from the files under dir.
func Open(dir string, limits Limits, now func() time.Time) (*Store, error) {
	s := &Store{dir: filepath.Join(dir, "reports"), limits: limits, now: now}
	if err := os.MkdirAll(s.dir, 0o750); err != nil {
		return nil, err
	}
	err := filepath.WalkDir(s.dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if strings.HasSuffix(path, ".tmp") {
			// A write that did not finish
			return os.Remove(path)
		}
		if !strings.HasSuffix(path, ".json") {
			return nil
		}
		meta, err := readMeta(path)
		if err != nil {
			log.Printf("store: skipping %s: %v", path, err)
			return nil
		}
		s.index = append(s.index, meta)
		s.bytes += meta.Size
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(s.index, func(i, j int) bool { return s.index[i].ReceivedAt.Before(s.index[j].ReceivedAt) })
	s.Sweep()
	return s, nil
}

func readMeta(path string) (Meta, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Meta{}, err
	}
	var stored report.Stored
	if err := json.Unmarshal(data, &stored); err != nil {
		return Meta{}, err
	}
	return metaOf(&stored, int64(len(data))), nil
}

func metaOf(stored *report.Stored, size int64) Meta {
	return Meta{
		ID: stored.ID, ReceivedAt: stored.ReceivedAt, Kind: stored.Kind, Source: stored.Source,
		Version: stored.App.Version, OS: stored.App.OS, Summary: stored.Summary(), Size: size,
	}
}

func (s *Store) path(id string, at time.Time) string {
	return filepath.Join(s.dir, at.UTC().Format("2006"), at.UTC().Format("01"), id+".json")
}

const idAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

func newID() (string, error) {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = idAlphabet[int(b[i])%len(idAlphabet)]
	}
	return "R-" + string(b), nil
}

// Add stores a report and returns its id. It refuses with ErrFull only when a single report
// would not fit; otherwise the oldest reports make room.
func (s *Store) Add(r *report.Report) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var id string
	for {
		candidate, err := newID()
		if err != nil {
			return "", err
		}
		if s.find(candidate) < 0 {
			id = candidate
			break
		}
	}
	stored := report.Stored{ID: id, ReceivedAt: s.now().UTC().Truncate(time.Millisecond), Report: *r}
	data, err := json.MarshalIndent(&stored, "", "  ")
	if err != nil {
		return "", err
	}
	if int64(len(data)) > s.limits.MaxBytes {
		return "", ErrFull
	}
	path := s.path(id, stored.ReceivedAt)
	if err := writeAtomically(path, data); err != nil {
		return "", err
	}
	s.index = append(s.index, metaOf(&stored, int64(len(data))))
	s.bytes += int64(len(data))
	s.sweepLocked()
	return id, nil
}

func writeAtomically(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

func (s *Store) find(id string) int {
	for i := range s.index {
		if s.index[i].ID == id {
			return i
		}
	}
	return -1
}

// Get reads a report.
func (s *Store) Get(id string) (*report.Stored, []byte, error) {
	if !idPattern.MatchString(id) {
		return nil, nil, ErrNotFound
	}
	s.mu.RLock()
	i := s.find(id)
	var meta Meta
	if i >= 0 {
		meta = s.index[i]
	}
	s.mu.RUnlock()
	if i < 0 {
		return nil, nil, ErrNotFound
	}
	data, err := os.ReadFile(s.path(id, meta.ReceivedAt))
	if err != nil {
		return nil, nil, err
	}
	var stored report.Stored
	if err := json.Unmarshal(data, &stored); err != nil {
		return nil, nil, err
	}
	return &stored, data, nil
}

// Delete removes a report.
func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.find(id)
	if i < 0 {
		return ErrNotFound
	}
	return s.removeLocked(i)
}

func (s *Store) removeLocked(i int) error {
	meta := s.index[i]
	if err := os.Remove(s.path(meta.ID, meta.ReceivedAt)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	s.index = append(s.index[:i], s.index[i+1:]...)
	s.bytes -= meta.Size
	return nil
}

// Filter selects reports for a list.
type Filter struct {
	Kind    string
	Version string
}

// List returns the newest reports first that pass the filter, a page at a time, and how many
// pass it in all.
func (s *Store) List(filter Filter, offset, limit int) ([]Meta, int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var page []Meta
	total := 0
	for i := len(s.index) - 1; i >= 0; i-- {
		meta := s.index[i]
		if (filter.Kind != "" && meta.Kind != filter.Kind) || (filter.Version != "" && meta.Version != filter.Version) {
			continue
		}
		if total >= offset && len(page) < limit {
			page = append(page, meta)
		}
		total++
	}
	return page, total
}

// Stats are the store's count and size.
func (s *Store) Stats() (int, int64) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.index), s.bytes
}

// Sweep removes what the limits no longer allow.
func (s *Store) Sweep() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
}

func (s *Store) sweepLocked() {
	cutoff := s.now().Add(-s.limits.MaxAge)
	for len(s.index) > 0 {
		oldest := s.index[0]
		if !oldest.ReceivedAt.Before(cutoff) && len(s.index) <= s.limits.MaxReports && s.bytes <= s.limits.MaxBytes {
			break
		}
		if err := s.removeLocked(0); err != nil {
			log.Printf("store: cannot remove %s: %v", oldest.ID, err)
			return
		}
	}
}

func (m Meta) String() string {
	return fmt.Sprintf("%s %s %s", m.ID, m.Kind, m.ReceivedAt.Format(time.RFC3339))
}
