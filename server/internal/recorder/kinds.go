// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/cache"

	"freelens-server/internal/timeline"
)

// kindSpec names a kind the recorder watches, and the resource whose list access guards its entries.
type kindSpec struct {
	Kind, APIVersion, Group, Resource string
	Namespaced                        bool
}

func (k *kindSpec) object(ns, name, uid string) timeline.Object {
	return timeline.Object{APIVersion: k.APIVersion, Kind: k.Kind, Namespace: ns, Name: name, UID: uid}
}

func (k *kindSpec) access(ns string) timeline.Access {
	return timeline.Access{Group: k.Group, Resource: k.Resource, Namespace: ns}
}

var kinds = map[string]*kindSpec{}

func addKind(k *kindSpec) *kindSpec {
	kinds[k.Kind] = k
	return k
}

var (
	deploymentKind  = addKind(&kindSpec{"Deployment", "apps/v1", "apps", "deployments", true})
	statefulSetKind = addKind(&kindSpec{"StatefulSet", "apps/v1", "apps", "statefulsets", true})
	daemonSetKind   = addKind(&kindSpec{"DaemonSet", "apps/v1", "apps", "daemonsets", true})
	replicaSetKind  = addKind(&kindSpec{"ReplicaSet", "apps/v1", "apps", "replicasets", true})
	cronJobKind     = addKind(&kindSpec{"CronJob", "batch/v1", "batch", "cronjobs", true})
	serviceKind     = addKind(&kindSpec{"Service", "v1", "", "services", true})
	ingressKind     = addKind(&kindSpec{"Ingress", "networking.k8s.io/v1", "networking.k8s.io", "ingresses", true})
	hpaKind         = addKind(&kindSpec{"HorizontalPodAutoscaler", "autoscaling/v2", "autoscaling", "horizontalpodautoscalers", true})
	configMapKind   = addKind(&kindSpec{"ConfigMap", "v1", "", "configmaps", true})
	secretKind      = addKind(&kindSpec{"Secret", "v1", "", "secrets", true})
	nodeKind        = addKind(&kindSpec{"Node", "v1", "", "nodes", false})
	podKind         = &kindSpec{"Pod", "v1", "", "pods", true}
	eventKind       = &kindSpec{"Event", "v1", "", "events", true}
)

func kindOfKey(key string) (*kindSpec, string) {
	parts := strings.SplitN(key, "/", 3)
	if len(parts) != 3 {
		return nil, ""
	}
	return kinds[parts[1]], parts[2]
}

func describe(o timeline.Object) string {
	if o.Namespace != "" {
		return o.Namespace + "/" + o.Name
	}
	return o.Name
}

// tracker records the changes of one kind from the snapshots its transform makes.
type tracker struct {
	spec     *kindSpec
	snapshot func(obj any) *Snapshot
	// revision is the workload revision a rollout of the snapshot is recorded under; nil for kinds
	// without a pod template.
	revision func(r *Recorder, s *Snapshot) int64
	// fields records the changes of the fields, in place of recordFields.
	fields func(r *Recorder, prev, cur *Snapshot, restored bool)
	// extra records what is particular to the kind between two snapshots the informer gave.
	extra func(r *Recorder, prev, cur *Snapshot)
}

// skip marks the snapshot of an object the recorder leaves out, such as a ReplicaSet a Deployment owns.
const skip = "skip"

func (t *tracker) transform(obj any) (any, error) {
	if _, done := obj.(*Snapshot); done {
		return obj, nil
	}
	return t.snapshot(obj), nil
}

func (r *Recorder) track(t *tracker, lw cache.ListerWatcher, example runtime.Object) cache.SharedIndexInformer {
	return r.newInformer(lw, example, t.transform, handlers{
		add: func(obj any, initial bool) {
			s, ok := obj.(*Snapshot)
			if !ok {
				return
			}
			if s.Info[skip] != "" {
				r.markSeen(stateKey(t.spec.Kind, s.UID))
				return
			}
			r.trackAdd(t, s, initial)
		},
		update: func(old, obj any) {
			prev, ok1 := old.(*Snapshot)
			cur, ok2 := obj.(*Snapshot)
			if ok1 && ok2 && cur.Info[skip] == "" {
				r.trackUpdate(t, prev, cur, false)
			}
		},
		delete: func(obj any) {
			if s, ok := obj.(*Snapshot); ok && s.Info[skip] == "" {
				r.trackDelete(t, s)
			}
		},
	})
}

func (r *Recorder) trackAdd(t *tracker, s *Snapshot, initial bool) {
	key := stateKey(t.spec.Kind, s.UID)
	r.markSeen(key)
	prev := (*saved)(nil)
	if initial {
		prev = r.loadSaved(key)
	}
	if prev == nil {
		s.Rolled = s.Template
		if t.revision != nil {
			s.Revision = t.revision(r, s)
		}
		createdNow := !initial || (!r.lastAlive.IsZero() && s.CreationTimestamp.After(r.lastAlive))
		if createdNow {
			r.recordCreated(t.spec, s)
		}
		r.saveState(key, s.saved())
		return
	}
	// Found again after a restart: what changed while the recorder was down.
	was := &Snapshot{ObjectMeta: s.ObjectMeta, Template: prev.Template, Rolled: prev.Rolled, Revision: prev.Revision, Fields: prev.Fields}
	r.trackUpdate(t, was, s, true)
}

// markSeen notes that the first lists, or what the informers have shown since, hold the object, so
// that the sweep after them does not take it for one deleted while the recorder was down.
func (r *Recorder) markSeen(key string) {
	if r.seen != nil {
		r.seen[key] = struct{}{}
	}
}

func (r *Recorder) trackUpdate(t *tracker, prev, cur *Snapshot, restored bool) {
	cur.Rolled, cur.Revision = prev.Rolled, prev.Revision
	if t.revision != nil {
		r.rollout(t, cur, restored)
	}
	if t.fields != nil {
		t.fields(r, prev, cur, restored)
	} else {
		r.recordFields(t.spec, prev, cur, restored)
	}
	if t.extra != nil && !restored {
		t.extra(r, prev, cur)
	}
	if !maps.Equal(prev.Template, cur.Template) || !maps.Equal(prev.Rolled, cur.Rolled) ||
		prev.Revision != cur.Revision || !maps.Equal(prev.Fields, cur.Fields) {
		r.saveState(stateKey(t.spec.Kind, cur.UID), cur.saved())
	}
}

func (r *Recorder) trackDelete(t *tracker, s *Snapshot) {
	r.markSeen(stateKey(t.spec.Kind, s.UID))
	o := t.spec.object(s.Namespace, s.Name, string(s.UID))
	r.emit(timeline.Record{
		Entry: timeline.Entry{
			ID: "deleted:" + string(s.UID), Time: time.Now(), Kind: timeline.KindDeleted, Severity: timeline.Info,
			Object: o, Summary: t.spec.Kind + " " + describe(o) + " deleted",
		},
		Access: t.spec.access(s.Namespace),
	})
	r.saveState(stateKey(t.spec.Kind, s.UID), nil)
}

func (r *Recorder) recordCreated(k *kindSpec, s *Snapshot) {
	o := k.object(s.Namespace, s.Name, string(s.UID))
	r.emit(timeline.Record{
		Entry: timeline.Entry{
			ID: "created:" + string(s.UID), Time: s.CreationTimestamp.Time, Kind: timeline.KindCreated, Severity: timeline.Info,
			Object: o, Summary: k.Kind + " " + describe(o) + " created", Actor: s.Write.Manager,
		},
		Access: k.access(s.Namespace),
	})
}

// whenWritten is the time of the object's last write, or now when the object does not say.
func whenWritten(s *Snapshot) time.Time {
	if s.Write.Time.IsZero() {
		return time.Now()
	}
	return s.Write.Time
}

// changedBy is when and by whom a change between two snapshots was made: the last write when it is
// newer than the one before, else now and unknown, as a write that leaves the managed fields as
// they were (a scale through the scale subresource, for one) does not say.
func changedBy(prev, cur *Snapshot) (time.Time, string) {
	if !cur.Write.Time.IsZero() && cur.Write.Time.After(prev.Write.Time) {
		return cur.Write.Time, cur.Write.Manager
	}
	return time.Now(), ""
}

const whileDown = "\n(changed while the recorder was not running)"

// rollout records a new revision of a workload whose pod template changed since its last rollout.
// A revision that appears before the template's change reaches the recorder (the informers of the
// two do not keep order) is recorded with that change.
func (r *Recorder) rollout(t *tracker, cur *Snapshot, restored bool) {
	rev := t.revision(r, cur)
	if rev <= cur.Revision || maps.Equal(cur.Rolled, cur.Template) {
		return
	}
	detail := strings.Join(diffLines(cur.Rolled, cur.Template), "\n")
	if restored {
		detail += whileDown
	}
	o := t.spec.object(cur.Namespace, cur.Name, string(cur.UID))
	r.emit(timeline.Record{
		Entry: timeline.Entry{
			ID: fmt.Sprintf("rollout:%s:%d", cur.UID, rev), Time: whenWritten(cur), Kind: timeline.KindRollout,
			Severity: timeline.Info, Object: o, Summary: fmt.Sprintf("%s %s rolled out revision %d", t.spec.Kind, describe(o), rev),
			Detail: detail, Actor: cur.Write.Manager,
		},
		Access: t.spec.access(cur.Namespace),
	})
	cur.Rolled, cur.Revision = cur.Template, rev
}

// recordFields records the changes of the fields other than the template: replicas as a scale,
// anything else as a configuration change. The replicas of a workload an HPA scales are the HPA's,
// whose own entries record its scales.
func (r *Recorder) recordFields(k *kindSpec, prev, cur *Snapshot, restored bool) {
	var scale, config []string
	for _, line := range diffLines(prev.Fields, cur.Fields) {
		if strings.HasPrefix(line, "replicas:") {
			scale = append(scale, line)
		} else {
			config = append(config, line)
		}
	}
	config = append(config, changedHiddenKeys(prev, cur)...)
	o := k.object(cur.Namespace, cur.Name, string(cur.UID))
	when, actor := changedBy(prev, cur)
	note := ""
	if restored {
		note = whileDown
	}
	if len(scale) > 0 && !r.scaledByHPA(k.Kind, cur.Namespace, cur.Name) {
		r.emit(timeline.Record{
			Entry: timeline.Entry{
				ID: fmt.Sprintf("scale:%s:%s", cur.UID, when.UTC().Format(time.RFC3339)), Time: when, Kind: timeline.KindScale,
				Severity: timeline.Info, Object: o, Summary: fmt.Sprintf("%s %s scaled: %s", k.Kind, describe(o), strings.TrimPrefix(scale[0], "replicas: ")),
				Detail: strings.TrimPrefix(note, "\n"), Actor: actor,
			},
			Access: k.access(cur.Namespace),
		})
	}
	if len(config) > 0 {
		r.emit(timeline.Record{
			Entry: timeline.Entry{
				ID: fmt.Sprintf("config:%s:%s", cur.UID, when.UTC().Format(time.RFC3339)), Time: when, Kind: timeline.KindConfig,
				Severity: timeline.Info, Object: o, Summary: fmt.Sprintf("%s %s changed: %s", k.Kind, describe(o), summarizeLines(config)),
				Detail: strings.Join(config, "\n") + note, Actor: actor,
			},
			Access: k.access(cur.Namespace),
		})
	}
}

// changedHiddenKeys are the keys of a Secret whose values changed, which only the hashes kept in
// memory tell: after a restart the recorder knows only which keys came and went.
func changedHiddenKeys(prev, cur *Snapshot) []string {
	var lines []string
	if prev.Hidden == nil || cur.Hidden == nil {
		return nil
	}
	for k, h := range cur.Hidden {
		if old, ok := prev.Hidden[k]; ok && old != h {
			lines = append(lines, "data "+k+": changed")
		}
	}
	slices.Sort(lines)
	return lines
}

// summarizeLines names what changed in a few words: the keys of the first lines.
func summarizeLines(lines []string) string {
	var keys []string
	for _, l := range lines {
		k, _, _ := strings.Cut(l, ":")
		keys = append(keys, k)
		if len(keys) == 3 {
			break
		}
	}
	s := strings.Join(keys, ", ")
	if len(lines) > 3 {
		s += fmt.Sprintf(" and %d more", len(lines)-3)
	}
	return s
}

// scaledByHPA is whether an HPA targets the workload.
func (r *Recorder) scaledByHPA(kind, namespace, name string) bool {
	if r.hpas == nil {
		return false
	}
	items, _ := r.hpas.GetIndexer().ByIndex(cache.NamespaceIndex, namespace)
	for _, item := range items {
		if h, ok := item.(*Snapshot); ok && h.Fields["target"] == kind+"/"+name {
			return true
		}
	}
	return false
}
