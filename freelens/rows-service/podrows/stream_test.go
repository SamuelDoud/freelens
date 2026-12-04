// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package podrows

import (
	"encoding/json"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

func pod(uid, name string) *corev1.Pod {
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{UID: types.UID(uid), Name: name, Namespace: "default"}}
}

type delta struct {
	S uint64            `json:"s"`
	A []json.RawMessage `json:"a"`
	C []json.RawMessage `json:"c"`
	D []uint32          `json:"d"`
}

func receive(t *testing.T, sub *Subscription) delta {
	t.Helper()
	select {
	case m := <-sub.C:
		var d delta
		if err := json.Unmarshal(m, &d); err != nil {
			t.Fatalf("batch is not JSON: %v: %s", err, m)
		}
		return d
	default:
		t.Fatal("no batch was sent")
		return delta{}
	}
}

func TestFlushSendsAddsChangesAndDeletesWithIncreasingSequence(t *testing.T) {
	s := NewStream()
	sub := s.Subscribe(nil, 8)

	s.Upsert(pod("a", "one"))
	s.Upsert(pod("b", "two"))
	s.Flush()
	first := receive(t, sub)
	if first.S != 1 || len(first.A) != 2 {
		t.Fatalf("first batch: want seq 1 with 2 adds, got %+v", first)
	}

	changed := pod("a", "one")
	changed.Spec.NodeName = "node-1"
	s.Upsert(changed)
	s.Remove(pod("b", "two"))
	s.Flush()
	second := receive(t, sub)
	if second.S != 2 || len(second.C) != 1 || len(second.D) != 1 {
		t.Fatalf("second batch: want seq 2 with 1 change and 1 delete, got %+v", second)
	}

	s.Upsert(changed)
	s.Flush()
	select {
	case m := <-sub.C:
		t.Fatalf("an update that changes no column sent a batch: %s", m)
	default:
	}
}

func TestReaderThatFallsBehindHasItsStreamEnded(t *testing.T) {
	s := NewStream()
	slow := s.Subscribe(nil, 1)

	s.Upsert(pod("a", "one"))
	s.Flush()
	s.Upsert(pod("b", "two"))
	s.Flush() // the buffer of one is full: this batch would be lost

	select {
	case <-slow.Overflow:
	default:
		t.Fatal("the stream of a reader that fell behind was not ended")
	}
	if _, still := s.subs[slow]; still {
		t.Fatal("the reader that fell behind is still subscribed")
	}
}

func TestRemoveDropsTheRowTheTransformComputed(t *testing.T) {
	s := NewStream()
	r := ComputeRow(pod("gone", "x"))
	s.stash["gone"] = &r // what the informer's transform does for a delete event
	s.Remove(pod("gone", "x"))
	if len(s.stash) != 0 {
		t.Fatalf("the transform's row of a deleted pod stayed: %d left", len(s.stash))
	}
}

func TestOverviewStatusFollowsPodGetStatus(t *testing.T) {
	ready := []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}
	notReady := []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionFalse}}
	cases := []struct {
		name   string
		status corev1.PodStatus
		want   string
	}{
		{"running and ready", corev1.PodStatus{Phase: corev1.PodRunning, Conditions: ready}, "Running"},
		{"running, not ready", corev1.PodStatus{Phase: corev1.PodRunning, Conditions: notReady}, "Pending"},
		{"pending", corev1.PodStatus{Phase: corev1.PodPending}, "Pending"},
		{"no phase yet", corev1.PodStatus{}, "Pending"},
		{"succeeded", corev1.PodStatus{Phase: corev1.PodSucceeded}, "Succeeded"},
		{"failed", corev1.PodStatus{Phase: corev1.PodFailed}, "Failed"},
		{"evicted", corev1.PodStatus{Phase: corev1.PodFailed, Reason: "Evicted"}, "Evicted"},
	}
	for _, c := range cases {
		p := pod("u", "p")
		p.Status = c.status
		if got := ComputeRow(p).OverviewStatus; got != c.want {
			t.Errorf("%s: want %s, got %s", c.name, c.want, got)
		}
	}
}

func TestSnapshotHoldsWhatTheBatchesCarriedNotWhatChangedSince(t *testing.T) {
	s := NewStream()

	s.Upsert(pod("a", "one"))
	s.Flush()
	// Appears and goes before the next flush: no batch carries either, so the snapshot must not hold it.
	s.Upsert(pod("b", "two"))
	s.Remove(pod("b", "two"))

	var snapshot struct {
		Seq  uint64            `json:"seq"`
		Rows []json.RawMessage `json:"rows"`
	}
	if err := json.Unmarshal(s.SnapshotJSON(nil), &snapshot); err != nil {
		t.Fatalf("snapshot is not JSON: %v", err)
	}
	if snapshot.Seq != 1 || len(snapshot.Rows) != 1 {
		t.Fatalf("want seq 1 with the 1 row sent, got %+v", snapshot)
	}
}

func podIn(uid, namespace string) *corev1.Pod {
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{UID: types.UID(uid), Name: uid, Namespace: namespace}}
}

func TestFilteredReaderGetsOnlyItsNamespacesWithoutSequenceGaps(t *testing.T) {
	s := NewStream()
	onlyMine := func(ns string) bool { return ns == "mine" }
	all := s.Subscribe(nil, 8)
	mine := s.Subscribe(onlyMine, 8)

	s.Upsert(podIn("a", "mine"))
	s.Upsert(podIn("b", "theirs"))
	s.Flush()
	if d := receive(t, all); len(d.A) != 2 {
		t.Fatalf("unfiltered reader: want 2 adds, got %+v", d)
	}
	if d := receive(t, mine); d.S != 1 || len(d.A) != 1 {
		t.Fatalf("filtered reader: want seq 1 with 1 add, got %+v", d)
	}

	s.Remove(podIn("b", "theirs"))
	s.Flush()
	receive(t, all)
	if d := receive(t, mine); d.S != 2 || len(d.A)+len(d.C)+len(d.D) != 0 {
		t.Fatalf("filtered reader: want an empty batch 2, got %+v", d)
	}

	var snapshot struct {
		Rows []json.RawMessage `json:"rows"`
	}
	s.Upsert(podIn("c", "theirs"))
	s.Flush()
	if err := json.Unmarshal(s.SnapshotJSON(onlyMine), &snapshot); err != nil {
		t.Fatal(err)
	}
	if len(snapshot.Rows) != 1 {
		t.Fatalf("filtered snapshot: want 1 row, got %d", len(snapshot.Rows))
	}
}
