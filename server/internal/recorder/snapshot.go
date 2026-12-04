// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Snapshot is what the recorder keeps of an object: the few fields whose changes it records, made by
// the informer's transform so that the cache holds no full object.
type Snapshot struct {
	metav1.ObjectMeta
	// Template are the fields of a workload's pod template; Rolled are those of its last rollout,
	// which the next rollout is compared with.
	Template map[string]string
	Rolled   map[string]string
	// Revision is the workload revision of the last rollout recorded.
	Revision int64
	// Fields are the other fields whose changes are recorded, such as replicas or a ConfigMap's keys.
	Fields map[string]string
	// Hidden are the hashes of a Secret's values, kept in memory only, to tell which keys changed.
	Hidden map[string]string
	// Info are facts the handlers read but do not compare, such as an HPA's last scale.
	Info map[string]string
	// Write is the latest write to the object other than to its status.
	Write lastWrite
}

type lastWrite struct {
	Time        time.Time
	Manager     string
	Subresource string
}

// saved is the part of a snapshot the store keeps, to compare with what the recorder finds after a
// restart.
type saved struct {
	Namespace string            `json:"ns,omitempty"`
	Name      string            `json:"name"`
	Template  map[string]string `json:"template,omitempty"`
	Rolled    map[string]string `json:"rolled,omitempty"`
	Revision  int64             `json:"revision,omitempty"`
	Fields    map[string]string `json:"fields,omitempty"`
}

func (s *Snapshot) saved() []byte {
	b, _ := json.Marshal(saved{Namespace: s.Namespace, Name: s.Name, Template: s.Template, Rolled: s.Rolled, Revision: s.Revision, Fields: s.Fields})
	return b
}

func (s *Snapshot) sameSaved(o *saved) bool {
	return maps.Equal(s.Template, o.Template) && maps.Equal(s.Rolled, o.Rolled) && s.Revision == o.Revision && maps.Equal(s.Fields, o.Fields)
}

// meta keeps what the recorder needs of an object's metadata.
func meta(m metav1.ObjectMeta) metav1.ObjectMeta {
	return metav1.ObjectMeta{
		Name: m.Name, Namespace: m.Namespace, UID: m.UID, ResourceVersion: m.ResourceVersion,
		Generation: m.Generation, CreationTimestamp: m.CreationTimestamp, OwnerReferences: m.OwnerReferences,
	}
}

// latestWrite is the newest entry of the managed fields that is not a write to the status: when the
// object last changed, and by which field manager.
func latestWrite(m metav1.ObjectMeta) lastWrite {
	var w lastWrite
	for _, f := range m.ManagedFields {
		if f.Subresource == "status" || f.Time == nil {
			continue
		}
		if f.Time.Time.After(w.Time) || f.Time.Time.Equal(w.Time) {
			w = lastWrite{Time: f.Time.Time, Manager: f.Manager, Subresource: f.Subresource}
		}
	}
	return w
}

const maxValueLength = 80

func short(s string) string {
	if len(s) > maxValueLength {
		return s[:maxValueLength-1] + "…"
	}
	return s
}

func hash(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])[:16]
}

// envValue says what an env variable is, without the value of a Secret.
func envValue(e corev1.EnvVar) string {
	f := e.ValueFrom
	switch {
	case f == nil:
		return short(e.Value)
	case f.SecretKeyRef != nil:
		return "Secret " + f.SecretKeyRef.Name + "/" + f.SecretKeyRef.Key
	case f.ConfigMapKeyRef != nil:
		return "ConfigMap " + f.ConfigMapKeyRef.Name + "/" + f.ConfigMapKeyRef.Key
	case f.FieldRef != nil:
		return "field " + f.FieldRef.FieldPath
	case f.ResourceFieldRef != nil:
		return "resource " + f.ResourceFieldRef.Resource
	}
	return "from a source"
}

func envFromName(e corev1.EnvFromSource) string {
	name := e.Prefix
	if name != "" {
		name += "* "
	}
	if e.ConfigMapRef != nil {
		return name + "ConfigMap " + e.ConfigMapRef.Name
	}
	if e.SecretRef != nil {
		return name + "Secret " + e.SecretRef.Name
	}
	return name + "source"
}

const restartedAtAnnotation = "kubectl.kubernetes.io/restartedAt"

// revisionLabels tell revisions of a template apart but change nothing in them.
var revisionLabels = []string{"pod-template-hash", "controller-revision-hash", "pod-template-generation"}

// templateFields are the fields of a pod template whose changes the timeline names one by one, as
// the desktop app's diff of two templates does; the rest of the template counts as "other".
func templateFields(t *corev1.PodTemplateSpec) map[string]string {
	f := map[string]string{}
	rest := t.DeepCopy()
	for _, label := range revisionLabels {
		delete(rest.Labels, label)
	}
	if at := t.Annotations[restartedAtAnnotation]; at != "" {
		f["restarted"] = at
		delete(rest.Annotations, restartedAtAnnotation)
	}
	describe := func(containers []corev1.Container) {
		for i := range containers {
			c := &containers[i]
			f["image "+c.Name] = c.Image
			for _, e := range c.Env {
				f["env "+c.Name+" "+e.Name] = envValue(e)
			}
			for _, e := range c.EnvFrom {
				f["envFrom "+c.Name+" "+envFromName(e)] = "set"
			}
			for name, q := range c.Resources.Requests {
				f["resources "+c.Name+" requests."+string(name)] = q.String()
			}
			for name, q := range c.Resources.Limits {
				f["resources "+c.Name+" limits."+string(name)] = q.String()
			}
			if len(c.Command) > 0 {
				f["command "+c.Name] = short(strings.Join(c.Command, " "))
			}
			if len(c.Args) > 0 {
				f["args "+c.Name] = short(strings.Join(c.Args, " "))
			}
			c.Image, c.Env, c.EnvFrom, c.Resources, c.Command, c.Args = "", nil, nil, corev1.ResourceRequirements{}, nil, nil
		}
	}
	describe(rest.Spec.InitContainers)
	describe(rest.Spec.Containers)
	b, _ := json.Marshal(rest)
	f["other"] = hash(b)
	return f
}

// diffLines says what changed between two sets of fields, one line each, in a stable order: "key: a
// → b", "key: + b", "key: − a".
func diffLines(before, after map[string]string) []string {
	keys := map[string]struct{}{}
	for k := range before {
		keys[k] = struct{}{}
	}
	for k := range after {
		keys[k] = struct{}{}
	}
	sorted := slices.Sorted(maps.Keys(keys))
	var lines []string
	for _, k := range sorted {
		was, had := before[k]
		is, has := after[k]
		switch {
		case had && has && was == is:
		case k == "other":
			lines = append(lines, "other fields changed")
		case k == "restarted":
			lines = append(lines, "restarted")
		case !had:
			lines = append(lines, k+": + "+is)
		case !has:
			lines = append(lines, k+": − "+was)
		default:
			lines = append(lines, k+": "+was+" → "+is)
		}
	}
	return lines
}
