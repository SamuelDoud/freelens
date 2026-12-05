// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package store

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"freelens-server/internal/timeline"
)

func open(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

var base = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

func rec(id string, minute int, ns, name string) timeline.Record {
	return timeline.Record{Entry: timeline.Entry{
		ID: id, Time: base.Add(time.Duration(minute) * time.Minute), Kind: timeline.KindConfig,
		Object: timeline.Object{Kind: "ConfigMap", Namespace: ns, Name: name}, Summary: id,
	}}
}

func ids(p timeline.Page) []string {
	var out []string
	for _, r := range p.Records {
		out = append(out, r.Entry.ID)
	}
	return out
}

func TestQueryAnswersNewestFirstAndPagesWithItsCursor(t *testing.T) {
	s := open(t)
	var records []timeline.Record
	for i := range 5 {
		records = append(records, rec(fmt.Sprint(i), i, "a", "x"))
	}
	if err := s.Apply(records, nil); err != nil {
		t.Fatal(err)
	}
	first, err := s.Query(timeline.Query{Limit: 2})
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(first); fmt.Sprint(got) != "[4 3]" || first.Next == "" {
		t.Fatalf("first page: %v next %q", got, first.Next)
	}
	second, _ := s.Query(timeline.Query{Limit: 2, Before: first.Next})
	if got := ids(second); fmt.Sprint(got) != "[2 1]" {
		t.Fatalf("second page: %v", got)
	}
	if first.Oldest == nil || !first.Oldest.Equal(base) {
		t.Fatalf("oldest: %v", first.Oldest)
	}
}

func TestQueryFiltersByNamespaceObjectAndTime(t *testing.T) {
	s := open(t)
	_ = s.Apply([]timeline.Record{rec("a1", 1, "a", "x"), rec("b1", 2, "b", "x"), rec("a2", 3, "a", "y"), rec("a3", 4, "a", "x")}, nil)
	cases := []struct {
		q    timeline.Query
		want string
	}{
		{timeline.Query{Namespace: "a"}, "[a3 a2 a1]"},
		{timeline.Query{Namespace: "a", Name: "x"}, "[a3 a1]"},
		{timeline.Query{Namespace: "a", Name: "x", ObjectKind: "configmap"}, "[a3 a1]"},
		{timeline.Query{Namespace: "a", Name: "x", ObjectKind: "Secret"}, "[]"},
		{timeline.Query{Name: "x"}, "[a3 b1 a1]"},
		{timeline.Query{Since: base.Add(2 * time.Minute), Until: base.Add(3 * time.Minute)}, "[a2 b1]"},
	}
	for _, c := range cases {
		p, err := s.Query(c.q)
		if err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(ids(p)); got != c.want && !(c.want == "[]" && got == "[]") {
			t.Errorf("%+v: want %s, got %s", c.q, c.want, got)
		}
	}
}

func TestARecordWithAKnownIDReplacesTheOldOne(t *testing.T) {
	s := open(t)
	_ = s.Apply([]timeline.Record{rec("e", 1, "a", "x")}, nil)
	again := rec("e", 1, "a", "x")
	again.Entry.Summary, again.Entry.Count = "counted", 5
	_ = s.Apply([]timeline.Record{again}, nil)
	p, _ := s.Query(timeline.Query{})
	if len(p.Records) != 1 || p.Records[0].Entry.Count != 5 {
		t.Fatalf("want the one replaced record, got %+v", p.Records)
	}
	moved := rec("e", 9, "b", "z")
	_ = s.Apply([]timeline.Record{moved}, nil)
	if p, _ := s.Query(timeline.Query{Namespace: "a"}); len(p.Records) != 0 {
		t.Fatalf("the index still holds the replaced record: %+v", p.Records)
	}
	if n, _, _ := s.Stats(); n != 1 {
		t.Fatalf("want 1 record, the store counts %d", n)
	}
}

func TestPruneKeepsTheHistoryWithinItsAgeAndSize(t *testing.T) {
	s := open(t)
	var records []timeline.Record
	for i := range 100 {
		records = append(records, rec(fmt.Sprint(i), i, "a", "x"))
	}
	_ = s.Apply(records, nil)
	now := base.Add(100 * time.Minute)
	n, err := s.Prune(now, 50*time.Minute, 0, 0)
	if err != nil || n != 50 {
		t.Fatalf("age: pruned %d, %v", n, err)
	}
	if n, _ := s.Prune(now, 0, 10, 0); n != 40 {
		t.Fatalf("count: pruned %d", n)
	}
	entries, size, _ := s.Stats()
	if entries != 10 {
		t.Fatalf("want 10 left, got %d", entries)
	}
	if n, _ := s.Prune(now, 0, 0, size/2); n != 5 {
		t.Fatalf("bytes: pruned %d", n)
	}
	p, _ := s.Query(timeline.Query{})
	if p.Records[len(p.Records)-1].Entry.ID != "95" {
		t.Fatalf("the oldest left should be 95, got %s", p.Records[len(p.Records)-1].Entry.ID)
	}
}

func TestStateIsSavedDeletedAndListedByPrefix(t *testing.T) {
	s := open(t)
	_ = s.Apply(nil, []StateOp{{Key: "obj/A/1", Value: []byte("one")}, {Key: "obj/B/2", Value: []byte("two")}, {Key: "meta/x", Value: []byte("m")}})
	if string(s.State("obj/A/1")) != "one" {
		t.Fatal("state not saved")
	}
	_ = s.Apply(nil, []StateOp{{Key: "obj/A/1"}})
	var keys []string
	_ = s.ForEachState("obj/", func(k string, _ []byte) { keys = append(keys, k) })
	if fmt.Sprint(keys) != "[obj/B/2]" {
		t.Fatalf("keys: %v", keys)
	}
}

// ratio is the file's size over the bytes of the records it holds, after a burst of records in the
// batches the recorder writes them in.
func burstRatio(t *testing.T) float64 {
	t.Helper()
	s := open(t)
	for batch := range 40 {
		var records []timeline.Record
		for i := range 500 {
			n := batch*500 + i
			r := rec(fmt.Sprintf("r%d", n), n, "ns", fmt.Sprintf("cm-%d", n%50))
			r.Entry.Detail = strings.Repeat("x", 600)
			records = append(records, r)
		}
		if err := s.Apply(records, nil); err != nil {
			t.Fatal(err)
		}
	}
	_, recordBytes, fileBytes := s.Stats()
	return float64(fileBytes) / float64(recordBytes)
}

func TestABurstFillsItsPages(t *testing.T) {
	ratio := burstRatio(t)
	t.Logf("file over record bytes: %.2f", ratio)
	if ratio > 2.5 {
		t.Fatalf("the file is %.2fx the bytes of its records", ratio)
	}
}
