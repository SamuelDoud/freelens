// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package recorder

import (
	"fmt"
	"strconv"
	"strings"

	appsv1 "k8s.io/api/apps/v1"
	autoscalingv2 "k8s.io/api/autoscaling/v2"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
)

func listWatch(c rest.Interface, resource string, selector fields.Selector) *cache.ListWatch {
	return cache.NewListWatchFromClient(c, resource, metav1.NamespaceAll, selector)
}

const ownerIndex = "owner"

// setupInformers creates the informers of every kind the recorder watches.
func (r *Recorder) setupInformers() {
	apps := r.client.AppsV1().RESTClient()
	core := r.client.CoreV1().RESTClient()
	all := fields.Everything()

	r.revisions = cache.NewSharedIndexInformer(listWatch(apps, "controllerrevisions", all), &appsv1.ControllerRevision{}, 0,
		cache.Indexers{ownerIndex: func(obj any) ([]string, error) {
			s, ok := obj.(*Snapshot)
			if !ok {
				return nil, nil
			}
			var owners []string
			for _, o := range s.OwnerReferences {
				owners = append(owners, string(o.UID))
			}
			return owners, nil
		}})
	_ = r.revisions.SetTransform(func(obj any) (any, error) {
		cr, ok := obj.(*appsv1.ControllerRevision)
		if !ok {
			return obj, nil
		}
		return &Snapshot{ObjectMeta: meta(cr.ObjectMeta), Revision: cr.Revision}, nil
	})
	_, _ = r.revisions.AddEventHandler(cache.ResourceEventHandlerDetailedFuncs{
		AddFunc: func(obj any, initial bool) {
			if !initial {
				r.revisionAppeared(obj)
			}
		},
		UpdateFunc: func(_, obj any) { r.revisionAppeared(obj) },
	})
	r.informers = append(r.informers, r.revisions)

	r.workloads["Deployment"] = r.track(deploymentTracker, listWatch(apps, "deployments", all), &appsv1.Deployment{})

	r.workloads["StatefulSet"] = r.track(statefulSetTracker, listWatch(apps, "statefulsets", all), &appsv1.StatefulSet{})

	r.workloads["DaemonSet"] = r.track(daemonSetTracker, listWatch(apps, "daemonsets", all), &appsv1.DaemonSet{})

	r.track(replicaSetTracker, listWatch(apps, "replicasets", all), &appsv1.ReplicaSet{})

	r.track(cronJobTracker, listWatch(r.client.BatchV1().RESTClient(), "cronjobs", all), &batchv1.CronJob{})

	r.track(serviceTracker, listWatch(core, "services", all), &corev1.Service{})
	r.track(ingressTracker,
		listWatch(r.client.NetworkingV1().RESTClient(), "ingresses", all), &networkingv1.Ingress{})
	r.hpas = r.track(hpaTracker,
		listWatch(r.client.AutoscalingV2().RESTClient(), "horizontalpodautoscalers", all), &autoscalingv2.HorizontalPodAutoscaler{})
	_ = r.hpas.AddIndexers(cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc})
	r.track(configMapTracker, listWatch(core, "configmaps", all), &corev1.ConfigMap{})
	r.track(nodeTracker,
		listWatch(core, "nodes", all), &corev1.Node{})
	r.watchSecrets()
	r.watchPods()
	r.watchEvents()
}

// The trackers of the kinds the recorder watches.
var (
	deploymentTracker = &tracker{
		spec: deploymentKind,
		snapshot: func(obj any) *Snapshot {
			d := obj.(*appsv1.Deployment)
			s := workloadSnapshot(d.ObjectMeta, &d.Spec.Template, d.Spec.Replicas)
			s.Fields["strategy"] = string(d.Spec.Strategy.Type)
			s.Info["revision"] = d.Annotations["deployment.kubernetes.io/revision"]
			return s
		},
		revision: func(_ *Recorder, s *Snapshot) int64 {
			n, _ := strconv.ParseInt(s.Info["revision"], 10, 64)
			return n
		},
	}
	statefulSetTracker = &tracker{
		spec: statefulSetKind,
		snapshot: func(obj any) *Snapshot {
			d := obj.(*appsv1.StatefulSet)
			s := workloadSnapshot(d.ObjectMeta, &d.Spec.Template, d.Spec.Replicas)
			s.Fields["updateStrategy"] = string(d.Spec.UpdateStrategy.Type)
			return s
		},
		revision: (*Recorder).ownedRevision,
	}
	daemonSetTracker = &tracker{
		spec: daemonSetKind,
		snapshot: func(obj any) *Snapshot {
			d := obj.(*appsv1.DaemonSet)
			s := workloadSnapshot(d.ObjectMeta, &d.Spec.Template, nil)
			s.Fields["updateStrategy"] = string(d.Spec.UpdateStrategy.Type)
			return s
		},
		revision: (*Recorder).ownedRevision,
	}
	replicaSetTracker = &tracker{
		spec: replicaSetKind,
		snapshot: func(obj any) *Snapshot {
			d := obj.(*appsv1.ReplicaSet)
			if metav1.GetControllerOf(d) != nil {
				// A Deployment's: its rollouts are the Deployment's.
				return &Snapshot{ObjectMeta: meta(d.ObjectMeta), Info: map[string]string{skip: "1"}}
			}
			return workloadSnapshot(d.ObjectMeta, &d.Spec.Template, d.Spec.Replicas)
		},
		revision: generation,
	}
	cronJobTracker = &tracker{
		spec: cronJobKind,
		snapshot: func(obj any) *Snapshot {
			c := obj.(*batchv1.CronJob)
			s := workloadSnapshot(c.ObjectMeta, &c.Spec.JobTemplate.Spec.Template, nil)
			s.Fields["schedule"] = c.Spec.Schedule
			s.Fields["suspend"] = strconv.FormatBool(c.Spec.Suspend != nil && *c.Spec.Suspend)
			s.Fields["concurrencyPolicy"] = string(c.Spec.ConcurrencyPolicy)
			if c.Spec.TimeZone != nil {
				s.Fields["timeZone"] = *c.Spec.TimeZone
			}
			return s
		},
		revision: generation,
	}
	serviceTracker   = &tracker{spec: serviceKind, snapshot: serviceSnapshot}
	ingressTracker   = &tracker{spec: ingressKind, snapshot: ingressSnapshot}
	hpaTracker       = &tracker{spec: hpaKind, snapshot: hpaSnapshot, extra: (*Recorder).hpaScaled}
	configMapTracker = &tracker{spec: configMapKind, snapshot: configMapSnapshot}
	nodeTracker      = &tracker{spec: nodeKind, snapshot: nodeSnapshot, fields: (*Recorder).nodeFields, extra: (*Recorder).nodeConditions}
)

func generation(_ *Recorder, s *Snapshot) int64 { return s.Generation }

// ownedRevision is the newest ControllerRevision of a StatefulSet or DaemonSet.
func (r *Recorder) ownedRevision(s *Snapshot) int64 {
	objs, _ := r.revisions.GetIndexer().ByIndex(ownerIndex, string(s.UID))
	var rev int64
	for _, o := range objs {
		if cr, ok := o.(*Snapshot); ok {
			rev = max(rev, cr.Revision)
		}
	}
	return rev
}

// revisionAppeared records the rollout of a StatefulSet or DaemonSet when its new ControllerRevision
// reaches the recorder after the change of its template.
func (r *Recorder) revisionAppeared(obj any) {
	cr, ok := obj.(*Snapshot)
	if !ok {
		return
	}
	owner := metav1.GetControllerOfNoCopy(cr)
	if owner == nil {
		return
	}
	inf, ok := r.workloads[owner.Kind]
	if !ok || owner.Kind == "Deployment" {
		return
	}
	item, exists, _ := inf.GetStore().GetByKey(cr.Namespace + "/" + owner.Name)
	s, isSnapshot := item.(*Snapshot)
	if !exists || !isSnapshot || s.UID != owner.UID {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	spec := kinds[owner.Kind]
	before := s.Revision
	r.rollout(&tracker{spec: spec, revision: (*Recorder).ownedRevision}, s, false)
	if s.Revision != before {
		r.saveState(stateKey(spec.Kind, s.UID), s.saved())
	}
}

func workloadSnapshot(m metav1.ObjectMeta, t *corev1.PodTemplateSpec, replicas *int32) *Snapshot {
	s := &Snapshot{ObjectMeta: meta(m), Template: templateFields(t), Fields: map[string]string{}, Info: map[string]string{}, Write: latestWrite(m)}
	if replicas != nil {
		s.Fields["replicas"] = strconv.Itoa(int(*replicas))
	}
	return s
}

func plainSnapshot(m metav1.ObjectMeta) *Snapshot {
	return &Snapshot{ObjectMeta: meta(m), Fields: map[string]string{}, Info: map[string]string{}, Write: latestWrite(m)}
}

func serviceSnapshot(obj any) *Snapshot {
	svc := obj.(*corev1.Service)
	s := plainSnapshot(svc.ObjectMeta)
	s.Fields["type"] = string(svc.Spec.Type)
	if svc.Spec.ExternalName != "" {
		s.Fields["externalName"] = svc.Spec.ExternalName
	}
	for k, v := range svc.Spec.Selector {
		s.Fields["selector "+k] = v
	}
	for _, p := range svc.Spec.Ports {
		name := p.Name
		if name == "" {
			name = fmt.Sprintf("%d/%s", p.Port, p.Protocol)
		}
		desc := fmt.Sprintf("%d → %s", p.Port, p.TargetPort.String())
		if p.NodePort != 0 {
			desc += fmt.Sprintf(" (node port %d)", p.NodePort)
		}
		s.Fields["port "+name] = desc
	}
	if svc.Spec.ExternalTrafficPolicy != "" {
		s.Fields["externalTrafficPolicy"] = string(svc.Spec.ExternalTrafficPolicy)
	}
	return s
}

func ingressSnapshot(obj any) *Snapshot {
	ing := obj.(*networkingv1.Ingress)
	s := plainSnapshot(ing.ObjectMeta)
	if ing.Spec.IngressClassName != nil {
		s.Fields["class"] = *ing.Spec.IngressClassName
	}
	backend := func(b networkingv1.IngressBackend) string {
		if b.Service == nil {
			if b.Resource != nil {
				return b.Resource.Kind + " " + b.Resource.Name
			}
			return ""
		}
		port := b.Service.Port.Name
		if port == "" {
			port = strconv.Itoa(int(b.Service.Port.Number))
		}
		return b.Service.Name + ":" + port
	}
	if ing.Spec.DefaultBackend != nil {
		s.Fields["default backend"] = backend(*ing.Spec.DefaultBackend)
	}
	for _, rule := range ing.Spec.Rules {
		if rule.HTTP == nil {
			continue
		}
		for _, p := range rule.HTTP.Paths {
			s.Fields["rule "+rule.Host+p.Path] = backend(p.Backend)
		}
	}
	for _, t := range ing.Spec.TLS {
		s.Fields["tls "+strings.Join(t.Hosts, ",")] = t.SecretName
	}
	return s
}

func hpaSnapshot(obj any) *Snapshot {
	h := obj.(*autoscalingv2.HorizontalPodAutoscaler)
	s := plainSnapshot(h.ObjectMeta)
	if h.Spec.MinReplicas != nil {
		s.Fields["minReplicas"] = strconv.Itoa(int(*h.Spec.MinReplicas))
	}
	s.Fields["maxReplicas"] = strconv.Itoa(int(h.Spec.MaxReplicas))
	s.Fields["target"] = h.Spec.ScaleTargetRef.Kind + "/" + h.Spec.ScaleTargetRef.Name
	for i, m := range h.Spec.Metrics {
		s.Fields[fmt.Sprintf("metric %d", i+1)] = describeMetric(m)
	}
	if h.Status.LastScaleTime != nil {
		s.Info["lastScaleTime"] = h.Status.LastScaleTime.UTC().Format("2006-01-02T15:04:05Z")
	}
	s.Info["desired"] = strconv.Itoa(int(h.Status.DesiredReplicas))
	s.Info["current"] = strconv.Itoa(int(h.Status.CurrentReplicas))
	return s
}

func describeMetric(m autoscalingv2.MetricSpec) string {
	target := func(t autoscalingv2.MetricTarget) string {
		switch {
		case t.AverageUtilization != nil:
			return fmt.Sprintf("%d%%", *t.AverageUtilization)
		case t.AverageValue != nil:
			return t.AverageValue.String() + " average"
		case t.Value != nil:
			return t.Value.String()
		}
		return string(t.Type)
	}
	switch {
	case m.Resource != nil:
		return string(m.Resource.Name) + " " + target(m.Resource.Target)
	case m.ContainerResource != nil:
		return m.ContainerResource.Container + " " + string(m.ContainerResource.Name) + " " + target(m.ContainerResource.Target)
	case m.Pods != nil:
		return "pods " + m.Pods.Metric.Name + " " + target(m.Pods.Target)
	case m.Object != nil:
		return "object " + m.Object.Metric.Name + " " + target(m.Object.Target)
	case m.External != nil:
		return "external " + m.External.Metric.Name + " " + target(m.External.Target)
	}
	return string(m.Type)
}

func configMapSnapshot(obj any) *Snapshot {
	cm := obj.(*corev1.ConfigMap)
	s := plainSnapshot(cm.ObjectMeta)
	for k, v := range cm.Data {
		s.Fields["data "+k] = "sha256:" + hash([]byte(v))
	}
	for k, v := range cm.BinaryData {
		s.Fields["binaryData "+k] = "sha256:" + hash(v)
	}
	return s
}

func nodeSnapshot(obj any) *Snapshot {
	n := obj.(*corev1.Node)
	s := plainSnapshot(n.ObjectMeta)
	s.Fields["unschedulable"] = strconv.FormatBool(n.Spec.Unschedulable)
	s.Fields["kubelet"] = n.Status.NodeInfo.KubeletVersion
	for _, t := range n.Spec.Taints {
		s.Fields["taint "+t.Key+":"+string(t.Effect)] = t.Value
	}
	for _, c := range n.Status.Conditions {
		if watchedConditions[c.Type] {
			s.Info["condition "+string(c.Type)] = string(c.Status) + "|" + c.Reason + "|" + c.LastTransitionTime.UTC().Format("2006-01-02T15:04:05Z")
		}
	}
	return s
}
