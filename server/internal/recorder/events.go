// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"

	"freelens-server/internal/timeline"
)

// EventSnapshot keeps what the timeline needs of an Event.
type EventSnapshot struct {
	metav1.ObjectMeta
	Involved timeline.Object
	Reason   string
	Message  string
	Count    int32
	First    time.Time
	Last     time.Time
	Source   string
}

func eventSnapshot(obj any) (any, error) {
	e, ok := obj.(*corev1.Event)
	if !ok {
		return obj, nil
	}
	first, last := e.FirstTimestamp.Time, e.LastTimestamp.Time
	if first.IsZero() {
		first = e.EventTime.Time
	}
	if first.IsZero() {
		first = e.CreationTimestamp.Time
	}
	if last.IsZero() {
		last = first
	}
	count := e.Count
	if e.Series != nil && e.Series.Count > count {
		count = e.Series.Count
		last = e.Series.LastObservedTime.Time
	}
	count = max(count, 1)
	source := e.ReportingController
	if source == "" {
		source = e.Source.Component
	}
	io := e.InvolvedObject
	return &EventSnapshot{
		ObjectMeta: metav1.ObjectMeta{Name: e.Name, Namespace: e.Namespace, UID: e.UID, ResourceVersion: e.ResourceVersion},
		Involved:   timeline.Object{APIVersion: io.APIVersion, Kind: io.Kind, Namespace: io.Namespace, Name: io.Name, UID: string(io.UID)},
		Reason:     e.Reason, Message: e.Message, Count: count, First: first, Last: last, Source: source,
	}, nil
}

// watchEvents records warning Events, compacted: the repeats of one reason and message on one object
// are one entry with a count, however many Event objects the cluster made of them.
func (r *Recorder) watchEvents() {
	lw := listWatch(r.client.CoreV1().RESTClient(), "events", fields.OneTermEqualSelector("type", corev1.EventTypeWarning))
	r.newInformer(lw, &corev1.Event{},
		func(obj any) (any, error) {
			if s, ok := obj.(*EventSnapshot); ok {
				return s, nil
			}
			return eventSnapshot(obj)
		},
		handlers{
			add: func(obj any, _ bool) {
				if e, ok := obj.(*EventSnapshot); ok {
					r.eventSeen(e, 0)
				}
			},
			update: func(old, obj any) {
				prev, _ := old.(*EventSnapshot)
				if e, ok := obj.(*EventSnapshot); ok && prev != nil && e.Count > prev.Count {
					r.eventSeen(e, prev.Count)
				}
			},
		})
}

// A group of repeats ends when it has been quiet for groupQuiet, or has lasted groupSpan: a problem
// that comes back later shows again on the timeline at the time it came back.
const (
	groupQuiet = time.Hour
	groupSpan  = 24 * time.Hour
)

type eventGroup struct {
	id    string
	first time.Time
	last  time.Time
	count int
	// counted are the Events counted into the group, with the count each brought.
	counted map[string]int32
}

// eventGroups are the open groups, at most max of them: past it, the quietest are forgotten, and a
// repeat of theirs starts a new group.
type eventGroups struct {
	max    int
	groups map[string]*eventGroup
}

func newEventGroups(max int) *eventGroups {
	return &eventGroups{max: max, groups: map[string]*eventGroup{}}
}

var (
	uuidPattern   = regexp.MustCompile(`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)
	hexPattern    = regexp.MustCompile(`\b[0-9a-f]{7,}\b`)
	numberPattern = regexp.MustCompile(`\d+`)
	quotedPattern = regexp.MustCompile(`"[^"]*"`)
)

// messageTemplate is a message with what changes between its repeats left out: ids, hashes, numbers
// and quoted names.
func messageTemplate(m string) string {
	m = uuidPattern.ReplaceAllString(m, "<id>")
	m = hexPattern.ReplaceAllString(m, "<hex>")
	m = quotedPattern.ReplaceAllString(m, `"…"`)
	return numberPattern.ReplaceAllString(m, "N")
}

func (g *eventGroups) evict() {
	if len(g.groups) < g.max {
		return
	}
	type aged struct {
		key  string
		last time.Time
	}
	all := make([]aged, 0, len(g.groups))
	for k, v := range g.groups {
		all = append(all, aged{k, v.last})
	}
	slices.SortFunc(all, func(a, b aged) int { return a.last.Compare(b.last) })
	for _, a := range all[:len(all)/10+1] {
		delete(g.groups, a.key)
	}
}

func (r *Recorder) eventSeen(e *EventSnapshot, before int32) {
	key := strings.Join([]string{e.Involved.Namespace, e.Involved.Kind, e.Involved.Name, e.Reason, messageTemplate(e.Message)}, "\x00")
	g := r.events.groups[key]
	if g != nil && (e.Last.Sub(g.last) > groupQuiet || e.Last.Sub(g.first) > groupSpan) {
		g = nil
	}
	if g == nil {
		r.events.evict()
		g = &eventGroup{id: "event:" + string(e.UID), first: e.First, last: e.Last, counted: map[string]int32{}}
		r.events.groups[key] = g
	}
	// An Event counted already brings only its new repeats.
	brought := e.Count - max(before, g.counted[string(e.UID)])
	if brought <= 0 {
		return
	}
	g.counted[string(e.UID)] = e.Count
	g.count += int(brought)
	if e.Last.After(g.last) {
		g.last = e.Last
	}
	summary := e.Reason + ": " + short1(e.Message, 300)
	detail := fmt.Sprintf("last seen %s", g.last.UTC().Format(time.RFC3339))
	if g.count > 1 {
		summary = fmt.Sprintf("%s (×%d)", summary, g.count)
		detail = fmt.Sprintf("%d times, first %s, last %s", g.count, g.first.UTC().Format(time.RFC3339), g.last.UTC().Format(time.RFC3339))
	}
	if e.Source != "" {
		detail += "\nreported by " + e.Source
	}
	ns := e.Namespace
	r.emit(timeline.Record{
		Entry: timeline.Entry{
			ID: g.id, Time: g.first, Kind: timeline.KindEvent, Severity: timeline.Warning, Object: e.Involved,
			Summary: summary, Detail: detail, Count: g.count,
		},
		Access: eventKind.access(ns),
	})
}

func short1(s string, n int) string {
	s = strings.ReplaceAll(s, "\n", " ")
	if len(s) > n {
		return s[:n-1] + "…"
	}
	return s
}
