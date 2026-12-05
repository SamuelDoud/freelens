// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	autoscalingv2 "k8s.io/api/autoscaling/v2"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/tools/cache"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"freelens-server/internal/metrics"
	"freelens-server/internal/store"
	"freelens-server/internal/timeline"
)

func init() {
	// The informers of the tests list from a fixed list, which is not a stream with a closing bookmark.
	_ = os.Setenv("KUBE_FEATURE_WatchListClient", "false")
}

func newTestRecorder(t *testing.T) *Recorder {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return New(Config{SecretData: true}, nil, nil, nil, st)
}

// drain takes what the handlers queued, and writes it to the store as the write loop would.
func drain(t *testing.T, r *Recorder) ([]timeline.Record, []store.StateOp) {
	t.Helper()
	var records []timeline.Record
	var states []store.StateOp
	for {
		select {
		case o := <-r.queue:
			if o.record != nil {
				records = append(records, *o.record)
			}
			if o.state != nil {
				states = append(states, *o.state)
			}
		default:
			if err := r.store.Apply(records, states); err != nil {
				t.Fatal(err)
			}
			return records, states
		}
	}
}

func deployment(revision, image string, replicas int32) *appsv1.Deployment {
	return &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			Name: "web", Namespace: "shop", UID: "d1",
			Annotations: map[string]string{"deployment.kubernetes.io/revision": revision},
		},
		Spec: appsv1.DeploymentSpec{
			Replicas: &replicas,
			Template: corev1.PodTemplateSpec{Spec: corev1.PodSpec{Containers: []corev1.Container{{
				Name: "app", Image: image, Env: []corev1.EnvVar{{Name: "LEVEL", Value: "info"}},
			}}}},
		},
	}
}

func snap(t *testing.T, tr *tracker, obj any) *Snapshot {
	t.Helper()
	s, err := tr.transform(obj)
	if err != nil {
		t.Fatal(err)
	}
	return s.(*Snapshot)
}

func TestARolloutIsRecordedUnderItsRevisionWithWhatChanged(t *testing.T) {
	r := newTestRecorder(t)
	v1 := snap(t, deploymentTracker, deployment("1", "nginx:1", 2))
	r.trackAdd(deploymentTracker, v1, false)
	created, _ := drain(t, r)
	if len(created) != 1 || created[0].Entry.ID != "created:d1" {
		t.Fatalf("want the created entry, got %+v", created)
	}

	// The template changes first; the controller sets the new revision afterwards.
	changed := snap(t, deploymentTracker, deployment("1", "nginx:2", 2))
	r.trackUpdate(deploymentTracker, v1, changed, false)
	if records, _ := drain(t, r); len(records) != 0 {
		t.Fatalf("no rollout before the revision: %+v", records)
	}
	v2 := snap(t, deploymentTracker, deployment("2", "nginx:2", 2))
	r.trackUpdate(deploymentTracker, changed, v2, false)
	records, states := drain(t, r)
	if len(records) != 1 {
		t.Fatalf("want 1 rollout, got %+v", records)
	}
	e := records[0].Entry
	if e.ID != "rollout:d1:2" || e.Kind != timeline.KindRollout || e.Detail != "image app: nginx:1 → nginx:2" {
		t.Fatalf("rollout: %+v", e)
	}
	if records[0].Access != (timeline.Access{Group: "apps", Resource: "deployments", Namespace: "shop"}) {
		t.Fatalf("access: %+v", records[0].Access)
	}
	if len(states) != 1 {
		t.Fatalf("the new state should be saved once, got %d", len(states))
	}
}

func TestAScaleIsRecordedUnlessAnHPAMadeIt(t *testing.T) {
	r := newTestRecorder(t)
	v1 := snap(t, deploymentTracker, deployment("1", "nginx:1", 2))
	v1.Rolled, v1.Revision = v1.Template, 1
	scaled := snap(t, deploymentTracker, deployment("1", "nginx:1", 5))
	scaled.Write = lastWrite{Time: time.Now(), Manager: "kubectl"}
	r.trackUpdate(deploymentTracker, v1, scaled, false)
	records, _ := drain(t, r)
	if len(records) != 1 || records[0].Entry.Kind != timeline.KindScale || !strings.Contains(records[0].Entry.Summary, "2 → 5") {
		t.Fatalf("want a scale 2 → 5, got %+v", records)
	}
	r.hpas = cache.NewSharedIndexInformer(&cache.ListWatch{}, &autoscalingv2.HorizontalPodAutoscaler{}, 0, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	hpa := hpaSnapshot(&autoscalingv2.HorizontalPodAutoscaler{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "shop", UID: "h1"},
		Spec:       autoscalingv2.HorizontalPodAutoscalerSpec{MaxReplicas: 10, ScaleTargetRef: autoscalingv2.CrossVersionObjectReference{Kind: "Deployment", Name: "web"}},
	})
	_ = r.hpas.GetIndexer().Add(hpa)
	byHPA := snap(t, deploymentTracker, deployment("1", "nginx:1", 7))
	r.trackUpdate(deploymentTracker, scaled, byHPA, false)
	if records, _ := drain(t, r); len(records) != 0 {
		t.Fatalf("an HPA's scale is the HPA's entry, got %+v", records)
	}
}

func TestARevisionSeenBeforeItsTemplateIsRecordedWithIt(t *testing.T) {
	r := newTestRecorder(t)
	s := snap(t, deploymentTracker, deployment("1", "nginx:1", 1))
	s.Rolled, s.Revision = s.Template, 1
	rev := int64(2)
	tr := &tracker{spec: statefulSetKind, revision: func(*Recorder, *Snapshot) int64 { return rev }}
	r.rollout(tr, s, false)
	if records, _ := drain(t, r); len(records) != 0 || s.Revision != 1 {
		t.Fatalf("nothing changed in the template yet: %+v, revision %d", records, s.Revision)
	}
	s.Template = snap(t, deploymentTracker, deployment("1", "nginx:2", 1)).Template
	r.rollout(tr, s, false)
	records, _ := drain(t, r)
	if len(records) != 1 || records[0].Entry.ID != "rollout:d1:2" {
		t.Fatalf("want the rollout of revision 2, got %+v", records)
	}
}

func TestConfigMapChangesNameTheKeysWithHashesNotValues(t *testing.T) {
	r := newTestRecorder(t)
	cm := func(v string) *corev1.ConfigMap {
		return &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "c", Namespace: "n", UID: "c1"}, Data: map[string]string{"level": v, "same": "x"}}
	}
	a, b := snap(t, configMapTracker, cm("debug")), snap(t, configMapTracker, cm("verbose"))
	r.trackUpdate(configMapTracker, a, b, false)
	records, _ := drain(t, r)
	if len(records) != 1 {
		t.Fatalf("want 1 config entry, got %+v", records)
	}
	d := records[0].Entry.Detail
	if !strings.HasPrefix(d, "data level: sha256:") || strings.Contains(d, "debug") || strings.Contains(d, "verbose") || strings.Contains(d, "same") {
		t.Fatalf("detail: %q", d)
	}
}

func TestSecretValuesNeverReachTheStore(t *testing.T) {
	r := newTestRecorder(t)
	tr := &tracker{spec: secretKind, snapshot: secretSnapshot}
	sec := func(pw string, extra bool) *corev1.Secret {
		s := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "n", UID: "s1"}, Data: map[string][]byte{"password": []byte(pw)}}
		if extra {
			s.Data["user"] = []byte("admin")
		}
		return s
	}
	a := snap(t, tr, sec("hunter2", false))
	r.trackAdd(tr, a, false)
	b := snap(t, tr, sec("hunter3", true))
	r.trackUpdate(tr, a, b, false)
	records, states := drain(t, r)
	all, _ := json.Marshal(struct {
		R []timeline.Record
		S []store.StateOp
	}{records, states})
	for _, secret := range []string{"hunter", "admin", a.Hidden["password"], b.Hidden["password"]} {
		if strings.Contains(string(all), secret) {
			t.Fatalf("%q reached the store: %s", secret, all)
		}
	}
	last := records[len(records)-1].Entry
	if last.Detail != "data user: + \ndata password: changed" {
		t.Fatalf("detail: %q", last.Detail)
	}
}

func TestChangesWhileDownAndDeletionsAreFoundAfterARestart(t *testing.T) {
	r := newTestRecorder(t)
	old := snap(t, configMapTracker, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "c", Namespace: "n", UID: "c1"}, Data: map[string]string{"k": "1"}})
	gone := snap(t, configMapTracker, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "g", Namespace: "n", UID: "g1"}})
	r.trackAdd(configMapTracker, old, false)
	r.trackAdd(configMapTracker, gone, false)
	drain(t, r)

	restarted := New(Config{}, nil, nil, nil, r.store)
	now := snap(t, configMapTracker, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "c", Namespace: "n", UID: "c1"}, Data: map[string]string{"k": "2"}})
	restarted.trackAdd(configMapTracker, now, true)
	restarted.sweepDeleted()
	records, _ := drain(t, restarted)
	if len(records) != 1 || !strings.Contains(records[0].Entry.Detail, "while the recorder was not running") {
		t.Fatalf("want the change, got %+v", records)
	}
	deleted := deletedIDs(t, r.store)
	if len(deleted) != 1 || deleted[0] != "deleted:g1" {
		t.Fatalf("want the deletion of g1 in the store, got %v", deleted)
	}
}

func deletedIDs(t *testing.T, st *store.Store) []string {
	t.Helper()
	page, err := st.Query(timeline.Query{Limit: 10000})
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, r := range page.Records {
		if r.Entry.Kind == timeline.KindDeleted {
			ids = append(ids, r.Entry.ID)
		}
	}
	return ids
}

// firstListFor runs an informer of ConfigMaps over a fixed list, as the recorder's own do.
func firstListFor(t *testing.T, r *Recorder, ctx context.Context, items []corev1.ConfigMap) {
	t.Helper()
	fake := watch.NewFake()
	t.Cleanup(fake.Stop)
	lw := &cache.ListWatch{
		ListFunc:  func(metav1.ListOptions) (runtime.Object, error) { return &corev1.ConfigMapList{Items: items}, nil },
		WatchFunc: func(metav1.ListOptions) (watch.Interface, error) { return fake, nil },
	}
	inf := r.track(configMapTracker, lw, &corev1.ConfigMap{})
	go inf.Run(ctx.Done())
}

func configMaps(n int) []corev1.ConfigMap {
	items := make([]corev1.ConfigMap, n)
	for i := range items {
		items[i] = corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprint("c", i), Namespace: "n", UID: types.UID(fmt.Sprint("u", i))}}
	}
	return items
}

func saveConfigMaps(t *testing.T, st *store.Store, items []corev1.ConfigMap) {
	t.Helper()
	var states []store.StateOp
	for _, c := range items {
		states = append(states, store.StateOp{Key: stateKey("ConfigMap", c.UID), Value: (&Snapshot{ObjectMeta: meta(c.ObjectMeta)}).saved()})
	}
	if err := st.Apply(nil, states); err != nil {
		t.Fatal(err)
	}
}

func TestTheSweepWaitsForTheHandlersOfTheFirstList(t *testing.T) {
	r := newTestRecorder(t)
	all := configMaps(2005)
	saveConfigMaps(t, r.store, all)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// The handlers are held: the informer has listed, they have not yet seen the list.
	r.mu.Lock()
	firstListFor(t, r, ctx, all[:2000])
	synced := make(chan bool, 1)
	go func() { synced <- r.waitSynced(ctx) }()
	select {
	case <-synced:
		t.Fatal("waitSynced returned while the handlers had not seen the first list")
	case <-time.After(100 * time.Millisecond):
	}
	r.mu.Unlock()
	select {
	case ok := <-synced:
		if !ok {
			t.Fatal("waitSynced was cancelled")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("waitSynced did not return once the handlers had run")
	}
	go func() {
		for range r.queue {
		}
	}()
	r.sweepDeleted()
	if got := len(deletedIDs(t, r.store)); got != 5 {
		t.Fatalf("want the 5 objects the list lacks recorded as deleted, got %d", got)
	}
}

func TestARestartDoesNotRewriteUnchangedState(t *testing.T) {
	r := newTestRecorder(t)
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "c", Namespace: "n", UID: "c1"}, Data: map[string]string{"k": "1"}}
	r.trackAdd(configMapTracker, snap(t, configMapTracker, cm), false)
	drain(t, r)

	restarted := New(Config{}, nil, nil, nil, r.store)
	restarted.trackAdd(configMapTracker, snap(t, configMapTracker, cm), true)
	if records, states := drain(t, restarted); len(records) != 0 || len(states) != 0 {
		t.Fatalf("an object that did not change was written again: %d records, %d states", len(records), len(states))
	}
}

func TestADeletionAlreadyRecordedIsNotRecordedAgain(t *testing.T) {
	r := newTestRecorder(t)
	gone := snap(t, configMapTracker, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "g", Namespace: "n", UID: "g1"}})
	r.trackAdd(configMapTracker, gone, false)
	drain(t, r)
	// The deletion was recorded but its state was not removed before the recorder stopped.
	first := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	_ = r.store.Apply([]timeline.Record{{Entry: timeline.Entry{
		ID: "deleted:g1", Time: first, Kind: timeline.KindDeleted, Object: timeline.Object{Kind: "ConfigMap", Namespace: "n", Name: "g", UID: "g1"}, Summary: "gone",
	}}}, nil)

	restarted := New(Config{}, nil, nil, nil, r.store)
	restarted.sweepDeleted()
	page, _ := r.store.Query(timeline.Query{})
	if len(page.Records) != 1 || !page.Records[0].Entry.Time.Equal(first) {
		t.Fatalf("the deletion was dated again: %+v", page.Records)
	}
	if r.store.State(stateKey("ConfigMap", "g1")) != nil {
		t.Fatal("the state of a deleted object should still be removed")
	}
}

func TestAnObjectAddedAfterTheFirstListIsNotSwept(t *testing.T) {
	r := newTestRecorder(t)
	// The store knows the object from before, and the first list did not hold it: it came back, or was
	// created, while the informers were still handling the first list.
	late := snap(t, configMapTracker, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "late", Namespace: "n", UID: "late1"}})
	_ = r.store.Apply(nil, []store.StateOp{{Key: stateKey("ConfigMap", "late1"), Value: late.saved()}})
	r.trackAdd(configMapTracker, late, false)
	r.sweepDeleted()
	if got := deletedIDs(t, r.store); len(got) != 0 {
		t.Fatalf("an object that is there was recorded as deleted: %v", got)
	}
}

func TestAnOwnedReplicaSetIsNotSwept(t *testing.T) {
	r := newTestRecorder(t)
	isController := true
	owned := appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{
		Name: "rs", Namespace: "n", UID: "rs1",
		OwnerReferences: []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "Deployment", Name: "web", UID: "d1", Controller: &isController}},
	}}
	_ = r.store.Apply(nil, []store.StateOp{{Key: stateKey("ReplicaSet", "rs1"), Value: (&Snapshot{ObjectMeta: meta(owned.ObjectMeta)}).saved()}})
	fake := watch.NewFake()
	t.Cleanup(fake.Stop)
	lw := &cache.ListWatch{
		ListFunc: func(metav1.ListOptions) (runtime.Object, error) {
			return &appsv1.ReplicaSetList{Items: []appsv1.ReplicaSet{owned}}, nil
		},
		WatchFunc: func(metav1.ListOptions) (watch.Interface, error) { return fake, nil },
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go r.track(replicaSetTracker, lw, &appsv1.ReplicaSet{}).Run(ctx.Done())
	if !r.waitSynced(ctx) {
		t.Fatal("not synced")
	}
	r.sweepDeleted()
	if got := deletedIDs(t, r.store); len(got) != 0 {
		t.Fatalf("an owned ReplicaSet, which the recorder skips, was recorded as deleted: %v", got)
	}
}

func TestAFullQueueHoldsStateWrites(t *testing.T) {
	r := New(Config{QueueSize: 1}, nil, nil, nil, nil)
	r.saveState("obj/ConfigMap/a", []byte("1"))
	written := make(chan struct{})
	go func() {
		r.saveState("obj/ConfigMap/b", []byte("2"))
		close(written)
	}()
	select {
	case <-written:
		t.Fatal("a state write was dropped or did not wait for room")
	case <-time.After(150 * time.Millisecond):
	}
	<-r.queue
	select {
	case <-written:
	case <-time.After(2 * time.Second):
		t.Fatal("the state write did not go through once there was room")
	}
	if o := <-r.queue; o.state == nil || o.state.Key != "obj/ConfigMap/b" {
		t.Fatalf("unexpected op %+v", o)
	}
}

func TestAFullQueueDropsARecordAfterAWait(t *testing.T) {
	r := New(Config{QueueSize: 1}, nil, nil, nil, nil)
	rec := timeline.Record{Entry: timeline.Entry{ID: "a", Time: time.Now(), Kind: timeline.KindEvent}}
	r.emit(rec)
	before := counterValue(t, metrics.RecorderDropped)
	start := time.Now()
	rec.Entry.ID = "b"
	r.emit(rec)
	if waited := time.Since(start); waited < recordWait-100*time.Millisecond || waited > recordWait+time.Second {
		t.Fatalf("a record should wait about %s for room, waited %s", recordWait, waited)
	}
	if got := counterValue(t, metrics.RecorderDropped) - before; got != 1 {
		t.Fatalf("want 1 dropped record counted, got %v", got)
	}
	if len(r.queue) != 1 {
		t.Fatal("the queue should hold only the first record")
	}
}

func warning(uid, msg string, count int32, at time.Time) *EventSnapshot {
	return &EventSnapshot{
		ObjectMeta: metav1.ObjectMeta{UID: types.UID(uid), Namespace: "n"},
		Involved:   timeline.Object{Kind: "Pod", Namespace: "n", Name: "p"},
		Reason:     "BackOff", Message: msg, Count: count, First: at, Last: at,
	}
}

func TestEventsOfOneReasonMessageAndObjectAreCountedNotRepeated(t *testing.T) {
	r := newTestRecorder(t)
	at := time.Now()
	r.eventSeen(warning("e1", "Back-off restarting failed container app in pod p_n(1234)", 1, at), 0)
	updated := warning("e1", "Back-off restarting failed container app in pod p_n(1234)", 4, at.Add(time.Minute))
	r.eventSeen(updated, 1)
	r.eventSeen(warning("e2", "Back-off restarting failed container app in pod p_n(5678)", 2, at.Add(2*time.Minute)), 0)
	records, _ := drain(t, r)
	p, _ := r.store.Query(timeline.Query{})
	if len(p.Records) != 1 || p.Records[0].Entry.Count != 6 || p.Records[0].Entry.ID != "event:e1" {
		t.Fatalf("want one entry counted 6, got %+v (queued %d)", p.Records, len(records))
	}
	// Quiet for longer than a group lasts: a new entry.
	r.eventSeen(warning("e3", "Back-off restarting failed container app in pod p_n(9)", 1, at.Add(3*time.Hour)), 0)
	drain(t, r)
	if p, _ := r.store.Query(timeline.Query{}); len(p.Records) != 2 {
		t.Fatalf("want a second group, got %+v", p.Records)
	}
}

func TestRestartsAndOOMKillsAreRecordedOncePerTermination(t *testing.T) {
	r := newTestRecorder(t)
	finished := metav1.NewTime(time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC))
	pod := func(reason string, at metav1.Time, restarts int32) *PodSnapshot {
		s, _ := podSnapshot(&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "p", Namespace: "n", UID: "p1"},
			Status: corev1.PodStatus{ContainerStatuses: []corev1.ContainerStatus{{
				Name: "app", RestartCount: restarts,
				LastTerminationState: corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: reason, ExitCode: 137, FinishedAt: at}},
			}}},
		})
		return s.(*PodSnapshot)
	}
	first := pod("OOMKilled", finished, 1)
	r.podTerminations(nil, first)
	same := pod("OOMKilled", finished, 1)
	r.podTerminations(first, same)
	next := pod("Error", metav1.NewTime(finished.Add(time.Minute)), 2)
	r.podTerminations(same, next)
	records, _ := drain(t, r)
	if len(records) != 2 || records[0].Entry.Kind != timeline.KindOOM || records[1].Entry.Kind != timeline.KindRestart {
		t.Fatalf("want an OOM kill and a restart, got %+v", records)
	}
	if records[0].Entry.ID != "restart:p1:app:2026-12-01T10:00:00Z" {
		t.Fatalf("id: %s", records[0].Entry.ID)
	}
}

func TestHelmRevisionsComeFromLabelsAndSkipSuperseded(t *testing.T) {
	r := newTestRecorder(t)
	release := func(status string) *Snapshot {
		return secretSnapshot(&corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: "sh.helm.release.v1.web.v3", Namespace: "n", UID: "h3",
				Labels: map[string]string{"owner": "helm", "name": "web", "version": "3", "status": status}},
			Type: helmReleaseType, Data: map[string][]byte{"release": []byte("H4sI...")},
		})
	}
	r.helmRevision(release("pending-upgrade"), "")
	r.helmRevision(release("deployed"), "pending-upgrade")
	r.helmRevision(release("superseded"), "deployed")
	records, _ := drain(t, r)
	if len(records) != 2 || records[1].Entry.ID != "helm:n/web:3" || !strings.HasSuffix(records[1].Entry.Summary, "deployed") {
		t.Fatalf("got %+v", records)
	}
	if strings.Contains(records[1].Entry.Detail+records[1].Entry.Summary, "H4sI") {
		t.Fatal("the release reached the record")
	}
}

func TestNodeConditionsAndCordonsAreRecorded(t *testing.T) {
	r := newTestRecorder(t)
	node := func(ready corev1.ConditionStatus, since time.Time, cordoned bool) *Snapshot {
		return nodeSnapshot(&corev1.Node{
			ObjectMeta: metav1.ObjectMeta{Name: "n1", UID: "u1"},
			Spec:       corev1.NodeSpec{Unschedulable: cordoned},
			Status: corev1.NodeStatus{Conditions: []corev1.NodeCondition{{
				Type: corev1.NodeReady, Status: ready, Reason: "KubeletNotReady", LastTransitionTime: metav1.NewTime(since),
			}}},
		})
	}
	t0 := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	a, b, c := node(corev1.ConditionTrue, t0, false), node(corev1.ConditionFalse, t0.Add(time.Hour), false), node(corev1.ConditionFalse, t0.Add(time.Hour), true)
	r.trackUpdate(nodeTracker, a, b, false)
	r.trackUpdate(nodeTracker, b, c, false)
	records, _ := drain(t, r)
	if len(records) != 2 {
		t.Fatalf("want not ready and cordoned, got %+v", records)
	}
	if records[0].Entry.Severity != timeline.Critical || records[0].Entry.ID != "condition:u1:Ready:2026-12-01T01:00:00Z" {
		t.Fatalf("not ready: %+v", records[0].Entry)
	}
	if !strings.HasSuffix(records[1].Entry.Summary, "cordoned") {
		t.Fatalf("cordon: %+v", records[1].Entry)
	}
}

func TestAnHPAScaleIsRecordedWithItsReplicas(t *testing.T) {
	r := newTestRecorder(t)
	hpa := func(desired int32, at time.Time) *Snapshot {
		lst := metav1.NewTime(at)
		return hpaSnapshot(&autoscalingv2.HorizontalPodAutoscaler{
			ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "n", UID: "h1"},
			Spec:       autoscalingv2.HorizontalPodAutoscalerSpec{MaxReplicas: 10, ScaleTargetRef: autoscalingv2.CrossVersionObjectReference{Kind: "Deployment", Name: "web"}},
			Status:     autoscalingv2.HorizontalPodAutoscalerStatus{DesiredReplicas: desired, LastScaleTime: &lst},
		})
	}
	t0 := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	r.trackUpdate(hpaTracker, hpa(2, t0), hpa(10, t0.Add(time.Minute)), false)
	records, _ := drain(t, r)
	if len(records) != 1 || records[0].Entry.Summary != "HorizontalPodAutoscaler n/web scaled Deployment/web from 2 to 10" || records[0].Entry.Severity != timeline.Warning {
		t.Fatalf("got %+v", records)
	}
}

func TestWhatIsOlderThanTheRetentionIsNotRecorded(t *testing.T) {
	r := newTestRecorder(t)
	r.cfg.Retention = 24 * time.Hour
	r.emit(timeline.Record{Entry: timeline.Entry{ID: "old", Time: time.Now().Add(-48 * time.Hour)}})
	r.emit(timeline.Record{Entry: timeline.Entry{ID: "new", Time: time.Now()}})
	if records, _ := drain(t, r); len(records) != 1 || records[0].Entry.ID != "new" {
		t.Fatalf("got %+v", records)
	}
}

func TestAScaleThatLeavesTheManagedFieldsIsDatedNowWithoutAnActor(t *testing.T) {
	r := newTestRecorder(t)
	helmWrite := lastWrite{Time: time.Now().Add(-time.Hour), Manager: "helm"}
	before := snap(t, deploymentTracker, deployment("1", "nginx:1", 2))
	before.Write, before.Rolled, before.Revision = helmWrite, before.Template, 1
	after := snap(t, deploymentTracker, deployment("1", "nginx:1", 0))
	after.Write = helmWrite
	r.trackUpdate(deploymentTracker, before, after, false)
	records, _ := drain(t, r)
	if len(records) != 1 || records[0].Entry.Actor != "" || time.Since(records[0].Entry.Time) > time.Minute {
		t.Fatalf("got %+v", records)
	}
}

func TestWhatIsQueuedWhenTheRecorderStopsIsStoredBeforeTheStoreCloses(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	r := New(Config{}, nil, nil, nil, st)
	ctx, cancel := context.WithCancel(context.Background())
	done := r.startWriter(ctx)
	for i := 0; i < 50; i++ {
		r.emit(timeline.Record{Entry: timeline.Entry{
			ID: fmt.Sprintf("e%d", i), Time: time.Now(), Kind: timeline.KindEvent, Severity: timeline.Info,
			Object: timeline.Object{Kind: "Pod", Namespace: "n", Name: "p"}, Summary: "s",
		}})
	}
	cancel()
	<-done
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	page, err := reopened.Query(timeline.Query{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Records) != 50 {
		t.Fatalf("want the 50 queued records stored, got %d", len(page.Records))
	}
}

func TestTheWriterIsStalledWhenNothingIsStoredForLong(t *testing.T) {
	r := newTestRecorder(t)
	r.flushedAt.Store(time.Now().UnixNano())
	if r.WriterStalled() {
		t.Fatal("a writer that just stored is not stalled")
	}
	r.flushedAt.Store(time.Now().Add(-stalledAfter - time.Second).UnixNano())
	if !r.WriterStalled() {
		t.Fatal("a writer that stored nothing for longer than the limit is stalled")
	}
}

func counterValue(t *testing.T, c prometheus.Counter) float64 {
	t.Helper()
	var m dto.Metric
	if err := c.Write(&m); err != nil {
		t.Fatal(err)
	}
	return m.GetCounter().GetValue()
}

func gaugeValue(t *testing.T, g prometheus.Gauge) float64 {
	t.Helper()
	var m dto.Metric
	if err := g.Write(&m); err != nil {
		t.Fatal(err)
	}
	return m.GetGauge().GetValue()
}

func TestTheStoreGaugesFollowTheWritesWithinASecond(t *testing.T) {
	r := newTestRecorder(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := r.startWriter(ctx)
	defer func() { cancel(); <-done }()
	for i := 0; i < 7; i++ {
		r.emit(timeline.Record{Entry: timeline.Entry{
			ID: fmt.Sprintf("g%d", i), Time: time.Now(), Kind: timeline.KindEvent, Object: timeline.Object{Kind: "Pod", Namespace: "n", Name: "p"},
		}})
	}
	deadline := time.Now().Add(4 * time.Second)
	for gaugeValue(t, metrics.StoreEntries) != 7 {
		if time.Now().After(deadline) {
			t.Fatalf("the entries gauge is %v after the write, want 7", gaugeValue(t, metrics.StoreEntries))
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestAFailedWriteIsCountedAndDropsItsRecords(t *testing.T) {
	r := newTestRecorder(t)
	if err := r.store.Close(); err != nil {
		t.Fatal(err)
	}
	errorsBefore, droppedBefore := counterValue(t, metrics.RecorderWriteErrors), counterValue(t, metrics.RecorderDropped)
	ctx, cancel := context.WithCancel(context.Background())
	done := r.startWriter(ctx)
	r.emit(timeline.Record{Entry: timeline.Entry{ID: "x", Time: time.Now(), Kind: timeline.KindEvent}})
	cancel()
	<-done
	if got := counterValue(t, metrics.RecorderWriteErrors) - errorsBefore; got < 1 {
		t.Fatalf("the failed write was not counted as an error: %v", got)
	}
	if got := counterValue(t, metrics.RecorderDropped) - droppedBefore; got < 1 {
		t.Fatalf("the records of the failed write were not counted as dropped: %v", got)
	}
}

func TestTheSizeLimitHoldsSoonAfterABurst(t *testing.T) {
	r := newTestRecorder(t)
	r.cfg.MaxBytes = 200_000
	r.cfg.PruneMinInterval = 100 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := r.startWriter(ctx)
	go r.pruneLoop(ctx)
	defer func() { cancel(); <-done }()
	time.Sleep(200 * time.Millisecond) // the loop's first prune finds nothing
	for i := 0; i < 3000; i++ {
		r.emit(timeline.Record{Entry: timeline.Entry{
			ID: fmt.Sprintf("b%d", i), Time: time.Now(), Kind: timeline.KindEvent, Summary: strings.Repeat("x", 300),
			Object: timeline.Object{Kind: "Pod", Namespace: "n", Name: "p"},
		}})
	}
	deadline := time.Now().Add(8 * time.Second)
	for {
		_, recordBytes, _ := r.store.Stats()
		if recordBytes > 0 && recordBytes <= r.cfg.MaxBytes {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the store holds %d bytes of records %s after a burst, limit %d", recordBytes, "8s", r.cfg.MaxBytes)
		}
		time.Sleep(50 * time.Millisecond)
	}
}
