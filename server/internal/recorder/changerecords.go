// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"context"
	"log"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/tools/cache"

	"freelens-server/internal/timeline"
)

var changeRecords = schema.GroupVersionResource{Group: "freelens.app", Version: "v1alpha1", Resource: "changerecords"}

// maxChangeDetail bounds the diff of a change record the store keeps.
const maxChangeDetail = 16 << 10

// ChangeSnapshot is the timeline record a ChangeRecord makes.
type ChangeSnapshot struct {
	metav1.ObjectMeta
	Record *timeline.Record
}

// watchChangeRecords records the change records Freelens clients write, once the cluster has their
// kind: it looks again every ten minutes until then.
func (r *Recorder) watchChangeRecords(ctx context.Context) {
	for {
		_, err := r.client.Discovery().ServerResourcesForGroupVersion(changeRecords.GroupVersion().String())
		if err == nil {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Minute):
		}
	}
	log.Printf("recorder: recording Freelens change records")
	res := r.dynamic.Resource(changeRecords)
	lw := &cache.ListWatch{
		ListFunc:  func(o metav1.ListOptions) (runtime.Object, error) { return res.List(ctx, o) },
		WatchFunc: func(o metav1.ListOptions) (watch.Interface, error) { return res.Watch(ctx, o) },
	}
	inf := cache.NewSharedIndexInformer(lw, &unstructured.Unstructured{}, 0, cache.Indexers{})
	_ = inf.SetTransform(func(obj any) (any, error) {
		if _, ok := obj.(*ChangeSnapshot); ok {
			return obj, nil
		}
		u, ok := obj.(*unstructured.Unstructured)
		if !ok {
			return obj, nil
		}
		return &ChangeSnapshot{
			ObjectMeta: metav1.ObjectMeta{Name: u.GetName(), Namespace: u.GetNamespace(), UID: u.GetUID(), ResourceVersion: u.GetResourceVersion()},
			Record:     changeRecord(u),
		}, nil
	})
	record := func(obj any) {
		if s, ok := obj.(*ChangeSnapshot); ok && s.Record != nil {
			r.emit(*s.Record)
		}
	}
	_, _ = inf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    record,
		UpdateFunc: func(_, obj any) { record(obj) },
	})
	inf.Run(ctx.Done())
}

func str(u map[string]any, path ...string) string {
	s, _, _ := unstructured.NestedString(u, path...)
	return s
}

// changeRecord is the timeline record of a ChangeRecord, under the same id the desktop app gives it.
func changeRecord(u *unstructured.Unstructured) *timeline.Record {
	o := u.Object
	id := str(o, "spec", "id")
	if id == "" {
		return nil
	}
	when, err := time.Parse(time.RFC3339Nano, str(o, "spec", "startedAt"))
	if err != nil {
		when = u.GetCreationTimestamp().Time
	}
	actor := str(o, "spec", "actor", "username")
	if str(o, "spec", "via", "kind") == "agent" {
		agent := str(o, "spec", "via", "provider")
		if model := str(o, "spec", "via", "model"); model != "" {
			agent += " " + model
		}
		actor += " via " + agent
	}
	severity := timeline.Info
	switch str(o, "spec", "outcome", "result") {
	case "failed", "conflict":
		severity = timeline.Warning
	}
	detail := str(o, "spec", "diff")
	if len(detail) > maxChangeDetail {
		detail = detail[:maxChangeDetail] + "\n…"
	}
	return &timeline.Record{
		Entry: timeline.Entry{
			ID: "change:" + id, Time: when, Kind: timeline.KindChange, Severity: severity,
			Object: timeline.Object{
				APIVersion: str(o, "spec", "target", "apiVersion"), Kind: str(o, "spec", "target", "kind"),
				Namespace: str(o, "spec", "target", "namespace"), Name: str(o, "spec", "target", "name"),
				UID: str(o, "spec", "target", "uid"),
			},
			Summary: str(o, "spec", "summary"), Detail: detail, Actor: actor,
		},
		Access: timeline.Access{Group: changeRecords.Group, Resource: changeRecords.Resource, Namespace: u.GetNamespace()},
	}
}
