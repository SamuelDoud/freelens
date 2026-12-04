// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"fmt"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"

	"freelens-server/internal/timeline"
)

var watchedConditions = map[corev1.NodeConditionType]bool{
	corev1.NodeReady: true, corev1.NodeMemoryPressure: true, corev1.NodeDiskPressure: true,
	corev1.NodePIDPressure: true, corev1.NodeNetworkUnavailable: true,
}

// nodeFields records a cordon or uncordon on its own, and the other changes (kubelet version,
// taints) as node entries.
func (r *Recorder) nodeFields(prev, cur *Snapshot, restored bool) {
	o := nodeKind.object("", cur.Name, string(cur.UID))
	when := whenWritten(cur)
	note := ""
	if restored {
		note = strings.TrimPrefix(whileDown, "\n")
	}
	var other []string
	for _, line := range diffLines(prev.Fields, cur.Fields) {
		if !strings.HasPrefix(line, "unschedulable:") {
			other = append(other, line)
			continue
		}
		summary, severity := "Node "+cur.Name+" uncordoned", timeline.Info
		if cur.Fields["unschedulable"] == "true" {
			summary, severity = "Node "+cur.Name+" cordoned", timeline.Warning
		}
		r.emit(timeline.Record{
			Entry: timeline.Entry{
				ID: fmt.Sprintf("cordon:%s:%s", cur.Name, when.UTC().Format(time.RFC3339)), Time: when, Kind: timeline.KindNode,
				Severity: severity, Object: o, Summary: summary, Detail: note, Actor: cur.Write.Manager,
			},
			Access: nodeKind.access(""),
		})
	}
	if len(other) > 0 {
		if note != "" {
			other = append(other, note)
		}
		r.emit(timeline.Record{
			Entry: timeline.Entry{
				ID: fmt.Sprintf("config:%s:%s", cur.UID, when.UTC().Format(time.RFC3339)), Time: when, Kind: timeline.KindNode,
				Severity: timeline.Info, Object: o, Summary: "Node " + cur.Name + " changed: " + summarizeLines(other),
				Detail: strings.Join(other, "\n"), Actor: cur.Write.Manager,
			},
			Access: nodeKind.access(""),
		})
	}
}

// nodeConditions records the transitions of a node's conditions: not ready, pressure, and back.
func (r *Recorder) nodeConditions(prev, cur *Snapshot) {
	o := nodeKind.object("", cur.Name, string(cur.UID))
	for t := range watchedConditions {
		key := "condition " + string(t)
		was, is := prev.Info[key], cur.Info[key]
		if is == "" || was == "" {
			continue
		}
		wasStatus, _, _ := strings.Cut(was, "|")
		parts := strings.SplitN(is, "|", 3)
		if len(parts) != 3 || parts[0] == wasStatus {
			continue
		}
		status, reason, since := parts[0], parts[1], parts[2]
		at, err := time.Parse(time.RFC3339, since)
		if err != nil {
			at = time.Now()
		}
		severity := timeline.Info
		var summary string
		if t == corev1.NodeReady {
			if status == string(corev1.ConditionTrue) {
				summary = "Node " + cur.Name + " is ready again"
			} else {
				summary, severity = "Node "+cur.Name+" is not ready", timeline.Critical
			}
		} else if status == string(corev1.ConditionTrue) {
			summary, severity = "Node "+cur.Name+": "+string(t), timeline.Warning
		} else {
			summary = "Node " + cur.Name + ": " + string(t) + " is over"
		}
		if reason != "" {
			summary += " (" + reason + ")"
		}
		r.emit(timeline.Record{
			Entry: timeline.Entry{
				ID: fmt.Sprintf("condition:%s:%s:%s", cur.UID, t, since), Time: at, Kind: timeline.KindNode,
				Severity: severity, Object: o, Summary: summary, Detail: string(t) + ": " + wasStatus + " → " + status,
			},
			Access: nodeKind.access(""),
		})
	}
}

// hpaScaled records a scale an HPA made, with the replicas before and after.
func (r *Recorder) hpaScaled(prev, cur *Snapshot) {
	at := cur.Info["lastScaleTime"]
	if at == "" || at == prev.Info["lastScaleTime"] {
		return
	}
	when, err := time.Parse(time.RFC3339, at)
	if err != nil {
		when = time.Now()
	}
	o := hpaKind.object(cur.Namespace, cur.Name, string(cur.UID))
	from, to := prev.Info["desired"], cur.Info["desired"]
	severity := timeline.Info
	detail := ""
	if to == cur.Fields["maxReplicas"] {
		severity, detail = timeline.Warning, "at its maximum of "+to+" replicas"
	}
	r.emit(timeline.Record{
		Entry: timeline.Entry{
			ID: fmt.Sprintf("scale:%s:%s", cur.UID, at), Time: when, Kind: timeline.KindScale, Severity: severity, Object: o,
			Summary: fmt.Sprintf("HorizontalPodAutoscaler %s scaled %s from %s to %s", describe(o), cur.Fields["target"], from, to),
			Detail:  detail, Actor: "horizontal-pod-autoscaler",
		},
		Access: hpaKind.access(cur.Namespace),
	})
}
