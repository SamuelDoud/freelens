// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"freelens-reports/internal/report"
)

func bug(text string) *report.Report {
	return &report.Report{Schema: 1, Kind: "bug", Description: text, App: report.App{Version: "2.11.0", OS: "linux"}}
}

func TestAddGetListDeleteAndReopen(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	s, err := Open(dir, Limits{MaxAge: 24 * time.Hour, MaxReports: 10, MaxBytes: 1 << 20}, clock)
	if err != nil {
		t.Fatal(err)
	}
	first, err := s.Add(bug("first"))
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Minute)
	second, _ := s.Add(bug("second\nmore"))

	if _, err := os.Stat(filepath.Join(dir, "reports", "2026", "12", first+".json")); err != nil {
		t.Fatalf("file: %v", err)
	}
	stored, data, err := s.Get(second)
	if err != nil || stored.Description != "second\nmore" || !strings.Contains(string(data), second) {
		t.Fatalf("get: %v %+v", err, stored)
	}
	page, total := s.List(Filter{}, 0, 1)
	if total != 2 || len(page) != 1 || page[0].ID != second || page[0].Summary != "second" {
		t.Fatalf("list: %v %d", page, total)
	}
	if page, total = s.List(Filter{Kind: "crash"}, 0, 10); total != 0 {
		t.Fatalf("filter: %v", page)
	}

	if _, _, err := s.Get("../../etc"); err != ErrNotFound {
		t.Fatalf("a path as id: %v", err)
	}
	os.WriteFile(filepath.Join(dir, "reports", "2026", "12", "R-XXXXXX.json.tmp"), []byte("{"), 0o600)

	reopened, err := Open(dir, Limits{MaxAge: 24 * time.Hour, MaxReports: 10, MaxBytes: 1 << 20}, clock)
	if err != nil {
		t.Fatal(err)
	}
	if count, _ := reopened.Stats(); count != 2 {
		t.Fatalf("reopened count %d", count)
	}
	if _, err := os.Stat(filepath.Join(dir, "reports", "2026", "12", "R-XXXXXX.json.tmp")); !os.IsNotExist(err) {
		t.Fatal("an unfinished write should be removed")
	}
	if err := reopened.Delete(first); err != nil {
		t.Fatal(err)
	}
	if _, _, err := reopened.Get(first); err != ErrNotFound {
		t.Fatalf("deleted: %v", err)
	}
}

func TestRetention(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	s, _ := Open(t.TempDir(), Limits{MaxAge: time.Hour, MaxReports: 2, MaxBytes: 1 << 20}, clock)
	a, _ := s.Add(bug("a"))
	b, _ := s.Add(bug("b"))
	c, _ := s.Add(bug("c"))
	if _, _, err := s.Get(a); err != ErrNotFound {
		t.Fatal("the count limit should drop the oldest")
	}
	now = now.Add(2 * time.Hour)
	s.Sweep()
	if count, _ := s.Stats(); count != 0 {
		t.Fatalf("age: %d left (%s %s)", count, b, c)
	}

	small, _ := Open(t.TempDir(), Limits{MaxAge: time.Hour, MaxReports: 100, MaxBytes: 600}, clock)
	x, _ := small.Add(bug(strings.Repeat("x", 200)))
	small.Add(bug(strings.Repeat("y", 200)))
	if _, _, err := small.Get(x); err != ErrNotFound {
		t.Fatal("the size limit should drop the oldest")
	}
	if _, err := small.Add(bug(strings.Repeat("z", 1000))); err != ErrFull {
		t.Fatalf("a report larger than the store: %v", err)
	}
}
