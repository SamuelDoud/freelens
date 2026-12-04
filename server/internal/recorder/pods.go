// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"

	"freelens-server/internal/timeline"
)

// PodSnapshot keeps, of a pod, the last termination of each container: enough to record restarts
// and OOM kills as they happen, with nothing of the pod's spec.
type PodSnapshot struct {
	metav1.ObjectMeta
	Owner      string
	Containers []terminated
}

type terminated struct {
	Container string
	Restarts  int32
	Reason    string
	ExitCode  int32
	Finished  time.Time
}

func podSnapshot(obj any) (any, error) {
	p, ok := obj.(*corev1.Pod)
	if !ok {
		return obj, nil
	}
	s := &PodSnapshot{ObjectMeta: metav1.ObjectMeta{Name: p.Name, Namespace: p.Namespace, UID: p.UID, ResourceVersion: p.ResourceVersion}}
	if owner := metav1.GetControllerOf(p); owner != nil {
		s.Owner = owner.Kind + " " + owner.Name
	}
	add := func(statuses []corev1.ContainerStatus) {
		for _, c := range statuses {
			t := c.LastTerminationState.Terminated
			// A pod that does not restart its containers keeps an OOM kill in its current state.
			if t == nil && c.State.Terminated != nil && c.State.Terminated.Reason == "OOMKilled" {
				t = c.State.Terminated
			}
			if t == nil {
				continue
			}
			s.Containers = append(s.Containers, terminated{
				Container: c.Name, Restarts: c.RestartCount, Reason: t.Reason, ExitCode: t.ExitCode, Finished: t.FinishedAt.Time,
			})
		}
	}
	add(p.Status.InitContainerStatuses)
	add(p.Status.ContainerStatuses)
	return s, nil
}

// watchPods records container restarts and OOM kills, each once: the id of an entry names the
// termination, so the first list after a restart records again only what the store lacks.
func (r *Recorder) watchPods() {
	r.newInformer(listWatch(r.client.CoreV1().RESTClient(), "pods", fields.Everything()), &corev1.Pod{},
		func(obj any) (any, error) {
			if s, ok := obj.(*PodSnapshot); ok {
				return s, nil
			}
			return podSnapshot(obj)
		},
		handlers{
			add: func(obj any, _ bool) {
				if s, ok := obj.(*PodSnapshot); ok {
					r.podTerminations(nil, s)
				}
			},
			update: func(old, obj any) {
				prev, _ := old.(*PodSnapshot)
				if s, ok := obj.(*PodSnapshot); ok {
					r.podTerminations(prev, s)
				}
			},
		})
}

func (r *Recorder) podTerminations(prev, cur *PodSnapshot) {
	known := map[string]time.Time{}
	if prev != nil {
		for _, c := range prev.Containers {
			known[c.Container] = c.Finished
		}
	}
	for _, c := range cur.Containers {
		if c.Finished.IsZero() || known[c.Container].Equal(c.Finished) {
			continue
		}
		kind, severity := timeline.KindRestart, timeline.Warning
		what := "restarted"
		if c.Reason == "OOMKilled" {
			kind, what = timeline.KindOOM, "was killed for running out of memory"
		} else if c.ExitCode == 0 {
			severity = timeline.Info
		}
		o := podKind.object(cur.Namespace, cur.Name, string(cur.UID))
		detail := fmt.Sprintf("%s, exit code %d, %d restarts", c.Reason, c.ExitCode, c.Restarts)
		if cur.Owner != "" {
			detail += "\nowner: " + cur.Owner
		}
		r.emit(timeline.Record{
			Entry: timeline.Entry{
				ID:   fmt.Sprintf("restart:%s:%s:%s", cur.UID, c.Container, c.Finished.UTC().Format(time.RFC3339)),
				Time: c.Finished, Kind: kind, Severity: severity, Object: o,
				Summary: fmt.Sprintf("Container %s of pod %s %s", c.Container, describe(o), what),
				Detail:  detail,
			},
			Access: podKind.access(cur.Namespace),
		})
	}
}
