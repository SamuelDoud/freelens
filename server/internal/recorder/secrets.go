// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/tools/cache"

	"freelens-server/internal/timeline"
)

const helmReleaseType = "helm.sh/release.v1"

var secretsResource = schema.GroupVersionResource{Version: "v1", Resource: "secrets"}

// watchSecrets records the key changes of Secrets and the revisions of Helm releases, which Helm
// keeps in Secrets: those only from their labels, never from the release they hold.
func (r *Recorder) watchSecrets() {
	secrets := &tracker{spec: secretKind, snapshot: secretSnapshot}
	var lw cache.ListerWatcher
	var example runtime.Object = &corev1.Secret{}
	if r.cfg.SecretData {
		lw = listWatch(r.client.CoreV1().RESTClient(), "secrets", fields.Everything())
	} else {
		// Metadata only: the recorder never receives the values.
		lw = &cache.ListWatch{
			ListFunc: func(o metav1.ListOptions) (runtime.Object, error) {
				return r.metadata.Resource(secretsResource).List(context.Background(), o)
			},
			WatchFunc: func(o metav1.ListOptions) (watch.Interface, error) {
				return r.metadata.Resource(secretsResource).Watch(context.Background(), o)
			},
		}
		example = &metav1.PartialObjectMetadata{}
	}
	r.newInformer(lw, example, secrets.transform, handlers{
		add: func(obj any, initial bool) {
			s, ok := obj.(*Snapshot)
			if !ok {
				return
			}
			if s.Info["helm"] != "" {
				r.helmRevision(s, "")
				return
			}
			r.trackAdd(secrets, s, initial)
		},
		update: func(old, obj any) {
			prev, ok1 := old.(*Snapshot)
			cur, ok2 := obj.(*Snapshot)
			if !ok1 || !ok2 {
				return
			}
			if cur.Info["helm"] != "" {
				r.helmRevision(cur, prev.Info["status"])
				return
			}
			r.trackUpdate(secrets, prev, cur, false)
		},
		delete: func(obj any) {
			if s, ok := obj.(*Snapshot); ok && s.Info["helm"] == "" {
				r.trackDelete(secrets, s)
			}
		},
	})
}

// secretSnapshot keeps a Secret's keys, and the hashes of their values in memory only; a Helm
// release's name, revision and status from its labels.
func secretSnapshot(obj any) *Snapshot {
	var m metav1.ObjectMeta
	var secret *corev1.Secret
	switch o := obj.(type) {
	case *corev1.Secret:
		m, secret = o.ObjectMeta, o
	case *metav1.PartialObjectMetadata:
		m = o.ObjectMeta
	default:
		return &Snapshot{Info: map[string]string{skip: "1"}}
	}
	s := plainSnapshot(m)
	if m.Labels["owner"] == "helm" && (secret == nil || secret.Type == helmReleaseType) {
		s.Info["helm"] = m.Labels["name"]
		s.Info["version"] = m.Labels["version"]
		s.Info["status"] = m.Labels["status"]
		return s
	}
	if secret != nil {
		s.Hidden = map[string]string{}
		for k, v := range secret.Data {
			s.Fields["data "+k] = ""
			s.Hidden[k] = hash(v)
		}
	}
	return s
}

// helmRevision records a revision of a Helm release, again when its status changes, except to
// superseded, which only says a newer revision followed.
func (r *Recorder) helmRevision(s *Snapshot, previousStatus string) {
	status := s.Info["status"]
	if status == previousStatus || (previousStatus != "" && status == "superseded") {
		return
	}
	release, version := s.Info["helm"], s.Info["version"]
	severity := timeline.Info
	if status == "failed" {
		severity = timeline.Warning
	}
	r.emit(timeline.Record{
		Entry: timeline.Entry{
			ID: fmt.Sprintf("helm:%s/%s:%s", s.Namespace, release, version), Time: s.CreationTimestamp.Time, Kind: timeline.KindHelm,
			Severity: severity,
			Object:   timeline.Object{APIVersion: "helm.sh/v3", Kind: "HelmRelease", Namespace: s.Namespace, Name: release},
			Summary:  fmt.Sprintf("Helm release %s/%s revision %s: %s", s.Namespace, release, version, status),
		},
		// Whoever may list the release's Secrets may read the release itself.
		Access: secretKind.access(s.Namespace),
	})
}
