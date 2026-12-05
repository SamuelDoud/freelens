// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package store

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"freelens-server/internal/timeline"
)

// childEnv marks the run of a test in a child process: reading a truncated file faults, and a fault
// that is not recovered ends the process, so the tests that provoke one must not run in the test's.
const childEnv = "FREELENS_STORE_CHILD_DIR"

var resetNow = time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

func filled(t *testing.T, path string) {
	t.Helper()
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	var records []timeline.Record
	for i := range 3000 {
		records = append(records, rec(fmt.Sprint(i), i%600, "a", fmt.Sprint("x", i)))
	}
	if err := s.Apply(records, []StateOp{{Key: "obj/A/1", Value: []byte("one")}}); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
}

func truncateHalf(t *testing.T, path string) {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, fi.Size()/2); err != nil {
		t.Fatal(err)
	}
}

func zeroMeta(t *testing.T, path string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteAt(make([]byte, 2*os.Getpagesize()), 0); err != nil {
		t.Fatal(err)
	}
}

func corruptFiles(t *testing.T, dir string) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(dir, "timeline.db.corrupt-*"))
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// runInChild runs the named test again in a child process with the directory in its environment.
func runInChild(t *testing.T, name, dir string) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^"+name+"$", "-test.v")
	cmd.Env = append(os.Environ(), childEnv+"="+dir)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("the child process failed: %v\n%s", err, out)
	}
}

func assertStartedEmpty(t *testing.T, s *Store, moved string) {
	t.Helper()
	if moved == "" {
		t.Fatal("the file was not set aside")
	}
	if n, _, _ := s.Stats(); n != 0 {
		t.Fatalf("a store set aside should start empty, it holds %d", n)
	}
	if s.State("obj/A/1") != nil {
		t.Fatal("the state of the old file is still there")
	}
	if err := s.Apply([]timeline.Record{rec("n", 1, "a", "x")}, nil); err != nil {
		t.Fatalf("the new store cannot be written: %v", err)
	}
}

func TestATruncatedStoreIsSetAsideAndStartsEmpty(t *testing.T) {
	if dir := os.Getenv(childEnv); dir != "" {
		s, moved, err := OpenOrReset(filepath.Join(dir, "timeline.db"), resetNow)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		assertStartedEmpty(t, s, moved)
		return
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "timeline.db")
	filled(t, path)
	truncateHalf(t, path)
	runInChild(t, "TestATruncatedStoreIsSetAsideAndStartsEmpty", dir)
	files := corruptFiles(t, dir)
	if len(files) != 1 || !strings.HasSuffix(files[0], ".corrupt-20261201T120000Z") {
		t.Fatalf("want the old file kept as .corrupt-<time>, got %v", files)
	}
}

func TestAFaultWhileOpeningIsRecoveredAsACorruptStore(t *testing.T) {
	if dir := os.Getenv(childEnv); dir != "" {
		skipInspection = true
		s, moved, err := OpenOrReset(filepath.Join(dir, "timeline.db"), resetNow)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		assertStartedEmpty(t, s, moved)
		return
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "timeline.db")
	filled(t, path)
	truncateHalf(t, path)
	runInChild(t, "TestAFaultWhileOpeningIsRecoveredAsACorruptStore", dir)
	if files := corruptFiles(t, dir); len(files) != 1 {
		t.Fatalf("want the old file kept, got %v", files)
	}
}

func TestZeroedMetaPagesAreSetAside(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "timeline.db")
	filled(t, path)
	zeroMeta(t, path)
	s, moved, err := OpenOrReset(path, resetNow)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	assertStartedEmpty(t, s, moved)
	if files := corruptFiles(t, dir); len(files) != 1 || files[0] != moved {
		t.Fatalf("want %s kept, got %v", moved, files)
	}
}

func TestAHealthyStoreIsOpenedAsItIsAndAMissingOneIsCreated(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "timeline.db")
	s, moved, err := OpenOrReset(path, resetNow)
	if err != nil || moved != "" {
		t.Fatalf("a new store: %q, %v", moved, err)
	}
	if err := s.Apply([]timeline.Record{rec("a", 1, "n", "x")}, nil); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s, moved, err = OpenOrReset(path, resetNow)
	if err != nil || moved != "" {
		t.Fatalf("a healthy store: %q, %v", moved, err)
	}
	defer s.Close()
	if n, _, _ := s.Stats(); n != 1 {
		t.Fatalf("the healthy store lost its records: %d", n)
	}
	if len(corruptFiles(t, dir)) != 0 {
		t.Fatal("a healthy store was set aside")
	}
}

func TestALockedStoreIsNotSetAside(t *testing.T) {
	defer func(old time.Duration) { lockTimeout = old }(lockTimeout)
	lockTimeout = 200 * time.Millisecond
	dir := t.TempDir()
	path := filepath.Join(dir, "timeline.db")
	holder, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	if err := holder.Apply([]timeline.Record{rec("a", 1, "n", "x")}, nil); err != nil {
		t.Fatal(err)
	}
	if s, moved, err := OpenOrReset(path, resetNow); err == nil {
		s.Close()
		t.Fatalf("a locked store was opened (moved %q)", moved)
	}
	if len(corruptFiles(t, dir)) != 0 {
		t.Fatal("a store that is only locked was set aside")
	}
	if n, _, _ := holder.Stats(); n != 1 {
		t.Fatal("the locked store lost its records")
	}
}

func TestOnlyTheNewestCorruptFileIsKept(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "timeline.db")
	for _, old := range []string{"20260101T000000Z", "20260201T000000Z"} {
		if err := os.WriteFile(path+".corrupt-"+old, []byte("old"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	filled(t, path)
	zeroMeta(t, path)
	s, moved, err := OpenOrReset(path, resetNow)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if files := corruptFiles(t, dir); len(files) != 1 || files[0] != moved {
		t.Fatalf("want only %s, got %v", moved, files)
	}
}
