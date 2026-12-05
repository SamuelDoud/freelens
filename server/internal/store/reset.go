// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package store

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"
)

// skipInspection turns the read-only inspection off, so that a test can reach the recovery of a fault
// that the inspection would have prevented.
var skipInspection bool

// minFileSize is the least a store's file holds: its two meta pages.
const minFileSize = 2 * 4096

// OpenOrReset opens the store, or sets its file aside and starts an empty one when the file is
// corrupt: shorter than the pages it says it holds, with unreadable meta pages, or one that faults
// or panics while it is opened. bbolt reads such a file through its memory map and ends the process
// with SIGBUS, over and over at every restart; the history it held is lost either way, and the file
// is kept as timeline.db.corrupt-<time> for inspection. A file that is only locked, unreadable
// because of permissions or I/O, or written by another version is not corrupt: those return an
// error and the file stays. movedTo is where the old file went, or empty.
func OpenOrReset(path string, now time.Time) (s *Store, movedTo string, err error) {
	corrupt := false
	if !skipInspection {
		var why string
		corrupt, why, err = inspect(path)
		if err != nil {
			return nil, "", err
		}
		if corrupt {
			log.Printf("store: %s is corrupt (%s)", path, why)
		}
	}
	if !corrupt {
		var recovered any
		s, recovered, err = openGuarded(path)
		switch {
		case recovered != nil:
			log.Printf("store: opening %s failed with %v", path, recovered)
			corrupt = true
		case err != nil:
			return nil, "", err
		default:
			return s, "", nil
		}
	}
	movedTo, err = setAside(path, now)
	if err != nil {
		return nil, "", err
	}
	log.Printf("store: the corrupt history was set aside as %s; starting with an empty one", movedTo)
	s, err = Open(path)
	if err != nil {
		return nil, movedTo, err
	}
	return s, movedTo, nil
}

// openGuarded opens the store, turning a fault or a panic of the memory-mapped file into a value.
func openGuarded(path string) (s *Store, recovered any, err error) {
	old := debug.SetPanicOnFault(true)
	defer debug.SetPanicOnFault(old)
	defer func() {
		if r := recover(); r != nil {
			s, recovered = nil, r
		}
	}()
	s, err = Open(path)
	return s, nil, err
}

// inspect reads the file without writing, which does not load its free list. It says whether the
// file is corrupt, and why.
func inspect(path string) (corrupt bool, why string, err error) {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) || (err == nil && info.Size() == 0) {
		return false, "", nil
	}
	if err != nil {
		return false, "", fmt.Errorf("opening %s: %w", path, err)
	}
	if info.Size() < minFileSize {
		return true, fmt.Sprintf("%d bytes is shorter than its meta pages", info.Size()), nil
	}
	db, err := bolt.Open(path, 0o600, &bolt.Options{ReadOnly: true, Timeout: lockTimeout})
	switch {
	case errors.Is(err, bolt.ErrInvalid), errors.Is(err, bolt.ErrChecksum):
		return true, err.Error(), nil
	case errors.Is(err, bolt.ErrTimeout):
		return false, "", fmt.Errorf("opening %s: another process holds the file: %w", path, err)
	case err != nil:
		return false, "", fmt.Errorf("opening %s: %w", path, err)
	}
	defer db.Close()
	err = db.View(func(tx *bolt.Tx) error {
		if tx.Size() > info.Size() {
			corrupt, why = true, fmt.Sprintf("it holds pages up to %d bytes and the file has %d", tx.Size(), info.Size())
		}
		return nil
	})
	return corrupt, why, err
}

const corruptSuffix = ".corrupt-"

// setAside renames the file to <path>.corrupt-<time> and deletes the older such files.
func setAside(path string, now time.Time) (string, error) {
	moved := path + corruptSuffix + now.UTC().Format("20060102T150405Z")
	if err := os.Rename(path, moved); err != nil {
		return "", fmt.Errorf("setting %s aside: %w", path, err)
	}
	older, _ := filepath.Glob(path + corruptSuffix + "*")
	for _, f := range older {
		if f != moved && strings.HasPrefix(f, path+corruptSuffix) {
			if err := os.Remove(f); err != nil {
				log.Printf("store: removing %s: %v", f, err)
			}
		}
	}
	return moved, nil
}
