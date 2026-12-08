/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeObject } from "@freelensapp/kube-object";

import type { CloudUpgradeInsight } from "../../../cloud/common/posture";
import type { CheckDefinition, CheckInputs, CheckSeverity } from "../finding";

/** What the preflight reads of the platform's own upgrade findings. */
export interface CloudInsightInputs extends CheckInputs {
  readonly cloudInsights?: readonly CloudUpgradeInsight[];
}

const severityOf: Record<CloudUpgradeInsight["status"], CheckSeverity | undefined> = {
  error: "critical",
  warning: "warning",
  unknown: "info",
  passing: undefined,
};

/** Clients and API names come from the cluster's users: a few, cut short, for the one line. */
const clientsOf = (insight: CloudUpgradeInsight) => {
  const clients = insight.deprecations.flatMap((deprecation) => deprecation.clients);
  const top = [...clients].sort((left, right) => right.requests - left.requests).slice(0, 3);

  return top.length
    ? `; called by ${top.map((client) => `${client.userAgent.slice(0, 60)} (${client.requests} in 30 days)`).join(", ")}${clients.length > 3 ? ` and ${clients.length - 3} more` : ""}`
    : "";
};

const detailOf = (insight: CloudUpgradeInsight) =>
  [
    insight.recommendation,
    ...insight.deprecations.map(
      (deprecation) =>
        `${deprecation.api}${deprecation.replacement ? ` → ${deprecation.replacement}` : ""}${deprecation.stopServingVersion ? `, removed in ${deprecation.stopServingVersion}` : ""}: ${deprecation.clients
          .slice(0, 5)
          .map((client) => `${client.userAgent} ${client.requests}`)
          .join("; ")}`,
    ),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);

const insightSubject = (insight: CloudUpgradeInsight): KubeObject =>
  ({
    kind: insight.provider === "eks" ? "EKSInsight" : "GKEInsight",
    selfLink: "",
    metadata: { name: insight.title, uid: `cloud-insight:${insight.provider}:${insight.id}` },
  }) as unknown as KubeObject;

/** The platform's own upgrade findings: EKS cluster insights, GKE deprecation insights. */
export const cloudInsightsCheck: CheckDefinition<CloudInsightInputs> = {
  id: "preflight-cloud-insights",
  title: "The platform's upgrade insights",
  severity: "warning",
  remedy:
    "The cloud platform checked the cluster for this upgrade itself, from the requests the API server saw over 30 days and from the add-ons it manages. Move the clients named to the replacement APIs, and update the add-ons, before upgrading.",
  run: ({ cloudInsights }, finding) =>
    (cloudInsights ?? []).flatMap((insight) => {
      const severity = severityOf[insight.status];

      return severity
        ? [
            finding(
              insightSubject(insight),
              `${insight.description || insight.title}${clientsOf(insight)}`,
              severity,
              insight.status,
              detailOf(insight),
            ),
          ]
        : [];
    }),
};
