/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isLoaded } from "../finding";
import { fromMatchLabels, matchesSelector } from "../label-selector";
import { byLabel, byNamespace, conditionOf, labelKey, namesOf, raw } from "./shared";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, CheckSeverity } from "../finding";
import type { LabelSelector } from "../label-selector";

const describeSelector = (selector: Partial<Record<string, string>>) =>
  Object.entries(selector)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");

/** The Services an Ingress sends to: of every path, and the default backend. */
const backendServices = (ingress: { spec?: any }): string[] => {
  const spec = ingress.spec ?? {};
  const names: unknown[] = (spec.rules ?? []).flatMap((rule: any) =>
    (rule.http?.paths ?? []).map((path: any) => path.backend?.service?.name ?? path.backend?.serviceName),
  );

  names.push(spec.defaultBackend?.service?.name ?? spec.backend?.serviceName);

  return [...new Set(names.filter((name): name is string => typeof name === "string"))];
};

/**
 * A load balancer with an address takes traffic from outside the cluster: with nothing behind it,
 * that traffic is dropped, which is worse than an internal Service sending nowhere.
 */
const externalSeverity = (service: KubeObject): CheckSeverity | undefined =>
  raw(service).spec?.type === "LoadBalancer" && (raw(service).status?.loadBalancer?.ingress ?? []).length > 0
    ? "critical"
    : undefined;

export const networkChecks: CheckDefinition[] = [
  {
    id: "service-no-pods",
    title: "Service selects no pods",
    severity: "warning",
    remedy:
      "No pod has the labels of the Service's selector, so it sends traffic nowhere. Check the selector against the labels of the pods it should reach. It is critical for a load balancer with an address, whose traffic from outside the cluster is dropped.",
    run: (inputs, finding) => {
      const { services, pods } = inputs;

      if (!isLoaded(inputs, "pods")) {
        return [];
      }

      const podsByLabel = byLabel(pods);

      return services.flatMap((service) => {
        const spec = raw(service).spec ?? {};
        const selector = spec.selector as Partial<Record<string, string>> | undefined;

        if (spec.type === "ExternalName" || !selector || Object.keys(selector).length === 0) {
          return [];
        }

        // Only the pods of the namespace with the first label of the selector can match: check the rest on those.
        const [key, value] = Object.entries(selector)[0];
        const candidates = podsByLabel.get(labelKey(service.metadata.namespace, key, value)) ?? [];

        return candidates.some((pod) => matchesSelector(fromMatchLabels(selector), pod.metadata.labels))
          ? []
          : [finding(service, `No pod matches ${describeSelector(selector)}`, externalSeverity(service))];
      });
    },
  },
  {
    id: "service-no-ready-pods",
    title: "Service has pods, none of them ready",
    severity: "warning",
    remedy:
      "The Service selects pods, but none is ready, so it sends traffic nowhere. Look at why the pods are not ready: a failing readiness probe, a crash, or a rollout in progress. It is critical for a load balancer with an address, whose traffic from outside the cluster is dropped.",
    run: (inputs, finding) => {
      if (!isLoaded(inputs, "pods")) {
        return [];
      }

      const podsByLabel = byLabel(inputs.pods);

      return inputs.services.flatMap((service) => {
        const spec = raw(service).spec ?? {};
        const selector = spec.selector as Partial<Record<string, string>> | undefined;

        if (spec.type === "ExternalName" || !selector || Object.keys(selector).length === 0) {
          return [];
        }

        const [key, value] = Object.entries(selector)[0];
        const selected = (podsByLabel.get(labelKey(service.metadata.namespace, key, value)) ?? []).filter(
          (pod) =>
            matchesSelector(fromMatchLabels(selector), pod.metadata.labels) &&
            !["Succeeded", "Failed"].includes(raw(pod).status?.phase),
        );
        const ready = selected.filter((pod) => conditionOf(pod, "Ready")?.status === "True");

        return selected.length > 0 && ready.length === 0
          ? [
              finding(
                service,
                `${selected.length} pods match ${describeSelector(selector)}, none is ready`,
                externalSeverity(service),
              ),
            ]
          : [];
      });
    },
  },
  {
    id: "ingress-missing-service",
    title: "Ingress sends to a missing Service",
    severity: "warning",
    remedy: "A path of the Ingress, or its default backend, names a Service that does not exist: requests to it fail.",
    run: (inputs, finding) => {
      const { ingresses, services } = inputs;

      if (!isLoaded(inputs, "services")) {
        return [];
      }

      const serviceNames = namesOf(services);

      return ingresses.flatMap((ingress) =>
        backendServices(raw(ingress))
          .filter((name) => !serviceNames.has(`${ingress.metadata.namespace}/${name}`))
          .map((name) => finding(ingress, `Service ${name} does not exist`)),
      );
    },
  },
  {
    id: "ingress-missing-class",
    title: "Ingress with an unknown class",
    severity: "warning",
    remedy: "The Ingress names an IngressClass that does not exist, so no ingress controller serves it.",
    run: ({ ingresses, ingressClasses }, finding) => {
      // Without any IngressClass listed, the user may not be allowed to list them: say nothing.
      if (ingressClasses.length === 0) {
        return [];
      }

      const classNames = new Set(ingressClasses.map((ingressClass) => ingressClass.metadata.name));

      return ingresses.flatMap((ingress) => {
        const className = raw(ingress).spec?.ingressClassName as string | undefined;

        return className && !classNames.has(className)
          ? [finding(ingress, `IngressClass ${className} does not exist`)]
          : [];
      });
    },
  },
  {
    id: "networkpolicy-no-pods",
    title: "NetworkPolicy selects no pods",
    severity: "info",
    remedy: "No pod in the namespace has the labels of the policy's pod selector, so the policy has no effect.",
    run: (inputs, finding) => {
      const { networkPolicies, pods } = inputs;

      if (!isLoaded(inputs, "pods")) {
        return [];
      }

      const podsByNamespace = byNamespace(pods);

      return networkPolicies.flatMap((policy) => {
        const selector = raw(policy).spec?.podSelector as LabelSelector | undefined;
        const isEmpty = !selector || (!selector.matchLabels && !selector.matchExpressions?.length);

        if (isEmpty) {
          return [];
        }

        const candidates = podsByNamespace.get(policy.metadata.namespace ?? "") ?? [];

        return candidates.some((pod) => matchesSelector(selector, pod.metadata.labels))
          ? []
          : [finding(policy, "Selects no pod of its namespace")];
      });
    },
  },
];
