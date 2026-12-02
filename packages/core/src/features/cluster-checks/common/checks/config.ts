/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isLoaded } from "../finding";
import { matchesSelector } from "../label-selector";
import { ageMs, byNamespace, minutes, namesOf, raw } from "./shared";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, Finding } from "../finding";
import type { LabelSelector } from "../label-selector";

/** The webhooks of a configuration whose Service does not exist. */
const webhooksWithoutService = (
  configuration: KubeObject,
  serviceNames: Set<string>,
): { name: string; service: string; failurePolicy: string }[] =>
  ((raw(configuration) as any).webhooks ?? []).flatMap((webhook: any) => {
    const service = webhook.clientConfig?.service;

    return service && !serviceNames.has(`${service.namespace}/${service.name}`)
      ? [
          {
            name: webhook.name,
            service: `${service.namespace}/${service.name}`,
            failurePolicy: webhook.failurePolicy ?? "Fail",
          },
        ]
      : [];
  });

export const storageChecks: CheckDefinition[] = [
  {
    id: "pvc-pending",
    title: "Volume claim pending",
    severity: "warning",
    remedy:
      "No volume is bound to the claim: no matching PersistentVolume, a StorageClass that does not exist or cannot provision, or a claim waiting for its first pod.",
    run: ({ persistentVolumeClaims, now }, finding) =>
      persistentVolumeClaims.flatMap((claim) => {
        const pending = raw(claim).status?.phase === "Pending";

        return pending && ageMs(claim.metadata.creationTimestamp, now) > minutes(2)
          ? [
              finding(
                claim,
                `Pending${raw(claim).spec?.storageClassName ? `, class ${raw(claim).spec.storageClassName}` : ""}`,
              ),
            ]
          : [];
      }),
  },
];

export const configChecks: CheckDefinition[] = [
  {
    id: "hpa-missing-target",
    title: "Autoscaler without its target",
    severity: "warning",
    remedy: "The HorizontalPodAutoscaler scales a Deployment or StatefulSet that does not exist, so it does nothing.",
    run: (inputs, finding) => {
      const { horizontalPodAutoscalers, deployments, statefulSets } = inputs;

      if (!isLoaded(inputs, "deployments") || !isLoaded(inputs, "statefulSets")) {
        return [];
      }

      const targets = { Deployment: namesOf(deployments), StatefulSet: namesOf(statefulSets) } as Record<
        string,
        Set<string>
      >;

      return horizontalPodAutoscalers.flatMap((hpa) => {
        const ref = raw(hpa).spec?.scaleTargetRef as { kind?: string; name?: string } | undefined;
        const known = ref?.kind ? targets[ref.kind] : undefined;

        return known && ref?.name && !known.has(`${hpa.metadata.namespace}/${ref.name}`)
          ? [finding(hpa, `${ref.kind} ${ref.name} does not exist`)]
          : [];
      });
    },
  },
  {
    id: "pdb-no-pods",
    title: "Disruption budget selects no pods",
    severity: "warning",
    remedy:
      "No pod matches the PodDisruptionBudget's selector, so it protects nothing. Check the selector against the pods' labels.",
    run: (inputs, finding) => {
      const { podDisruptionBudgets, pods } = inputs;

      if (!isLoaded(inputs, "pods")) {
        return [];
      }

      const podsByNamespace = byNamespace(pods);

      return podDisruptionBudgets.flatMap((budget) => {
        const selector = raw(budget).spec?.selector as LabelSelector | undefined;

        if (!selector) {
          return [];
        }

        const candidates = podsByNamespace.get(budget.metadata.namespace ?? "") ?? [];

        return candidates.some((pod) => matchesSelector(selector, pod.metadata.labels))
          ? []
          : [finding(budget, "Selects no pod")];
      });
    },
  },
  {
    id: "pdb-blocks-evictions",
    title: "Disruption budget allows no evictions",
    severity: "warning",
    remedy:
      "The PodDisruptionBudget allows no pod to be evicted now, which blocks draining its nodes, for upgrades for example. Add replicas or relax the budget.",
    run: ({ podDisruptionBudgets }, finding) =>
      podDisruptionBudgets.flatMap((budget) => {
        const status = raw(budget).status ?? {};

        return status.expectedPods > 0 && status.disruptionsAllowed === 0
          ? [finding(budget, `0 of ${status.expectedPods} pods may be evicted`)]
          : [];
      }),
  },
  {
    id: "webhook-missing-service",
    title: "Admission webhook without its Service",
    severity: "critical",
    remedy:
      "An admission webhook calls a Service that does not exist. With failurePolicy Fail, every API request the webhook matches is refused: delete the webhook configuration or restore its Service.",
    run: (inputs, finding) => {
      const { validatingWebhookConfigurations, mutatingWebhookConfigurations, services } = inputs;

      if (!isLoaded(inputs, "services")) {
        return [];
      }

      const serviceNames = namesOf(services);

      return [...validatingWebhookConfigurations, ...mutatingWebhookConfigurations].flatMap(
        (configuration): Finding[] =>
          webhooksWithoutService(configuration, serviceNames).map(({ name, service, failurePolicy }) =>
            finding(
              configuration,
              `Webhook ${name}: Service ${service} does not exist (failurePolicy ${failurePolicy})`,
              // With failurePolicy Ignore the API server lets requests through: broken, but blocking nothing.
              failurePolicy === "Fail" ? "critical" : "warning",
            ),
          ),
      );
    },
  },
];
