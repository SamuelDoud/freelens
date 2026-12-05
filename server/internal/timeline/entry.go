// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package timeline holds the entries of the "what changed" timeline, in the JSON the desktop app
// reads from `GET /freelens/v1/timeline`.
package timeline

import "time"

// Kinds of entries.
const (
	KindRollout = "rollout"
	KindScale   = "scale"
	KindConfig  = "config"
	KindHelm    = "helm"
	KindChange  = "change"
	KindRestart = "restart"
	KindOOM     = "oom"
	KindEvent   = "event"
	KindNode    = "node"
	KindCreated = "created"
	KindDeleted = "deleted"
	KindOther   = "other"
)

// Severities.
const (
	Info     = "info"
	Warning  = "warning"
	Critical = "critical"
)

// Object names the object an entry is about.
type Object struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Namespace  string `json:"namespace,omitempty"`
	Name       string `json:"name"`
	UID        string `json:"uid,omitempty"`
}

// Entry is one thing that changed or went wrong. Its id is built the same way the desktop app builds
// the ids of the entries it reads from the cluster, so that the two merge.
type Entry struct {
	ID       string    `json:"id"`
	Time     time.Time `json:"time"`
	Kind     string    `json:"kind"`
	Severity string    `json:"severity"`
	Object   Object    `json:"object"`
	Summary  string    `json:"summary"`
	Detail   string    `json:"detail,omitempty"`
	Actor    string    `json:"actor,omitempty"`
	Source   string    `json:"source"`
	// Count is how many times an Event repeated, for an entry that stands for several.
	Count int `json:"count,omitempty"`
}

// Access names what a caller must be allowed to list to see an entry.
type Access struct {
	Group     string `json:"group,omitempty"`
	Resource  string `json:"resource"`
	Namespace string `json:"namespace,omitempty"`
}

// Record is an entry as the recorder stores it: with the access that guards it, which the gateway
// checks against the caller's RBAC and never sends on.
type Record struct {
	Entry  Entry  `json:"entry"`
	Access Access `json:"access"`
}

// Page is what the recorder answers to a query: records newest first, the cursor of the next page,
// and the time of the oldest record it holds.
type Page struct {
	Records []Record   `json:"records"`
	Next    string     `json:"next,omitempty"`
	Oldest  *time.Time `json:"oldest,omitempty"`
}

// Response is what the gateway answers to `GET /freelens/v1/timeline`.
type Response struct {
	Entries []Entry    `json:"entries"`
	Oldest  *time.Time `json:"oldest,omitempty"`
	// Truncated says that there was more to answer than the entries show: the request's limit, or the
	// pages the gateway reads, ended first. Then Oldest is not how far back the answer reaches.
	Truncated bool `json:"truncated,omitempty"`
}

// Query selects entries. Namespace, ObjectKind and Name match the entry's object; the times bound the
// entry's time.
type Query struct {
	Namespace  string
	ObjectKind string
	Name       string
	Since      time.Time
	Until      time.Time
	Limit      int
	// Before is the cursor of a previous page.
	Before string
}
