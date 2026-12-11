/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudFeature, CloudId } from "../../control-plane/common/provider";

export type { CloudFeature, CloudId };

export const cloudIds: readonly CloudId[] = ["aws", "gcp", "azure"];

/** The clouds Freelens reads; AKS is detected, and nothing of Azure is read yet. */
export const readCloudIds: readonly CloudId[] = ["aws", "gcp"];

export const cloudLabels: Record<CloudId, string> = {
  aws: "AWS",
  gcp: "Google Cloud",
  azure: "Azure",
};

/** What a call is made for: a feature, or the credentials and the identity check every feature needs first. */
export type CloudPurpose = CloudFeature | "credentials" | "identity";

export interface CloudFeatureInfo {
  readonly id: CloudFeature;
  readonly label: string;
  readonly defaultOn: boolean;
  readonly description: string;
  /** Planned: the switch exists, but no source reads for it yet, so the settings do not show it. */
  readonly planned?: true;
}

export const cloudFeatures: readonly CloudFeatureInfo[] = [
  {
    id: "history",
    label: "Control-plane history",
    defaultOn: true,
    description: "The time ranges of the Control plane page, from CloudWatch (EKS) or Cloud Monitoring (GKE).",
  },
  {
    id: "managed-prometheus",
    label: "Managed Prometheus",
    defaultOn: true,
    description: "Control-plane history from a managed Prometheus that scrapes the cluster.",
    planned: true,
  },
  {
    id: "posture",
    label: "Posture checks",
    defaultOn: true,
    description:
      "The cluster's cloud configuration as findings on the Checks page: endpoint access, logging, encryption, version support, add-ons, node groups, free subnet addresses.",
  },
  {
    id: "upgrade-insights",
    label: "Upgrade insights",
    defaultOn: true,
    description: "The platform's own upgrade findings, such as deprecated APIs still called, in Upgrade preflight.",
  },
  {
    id: "load-balancers",
    label: "Load balancer health",
    defaultOn: true,
    description:
      "The state and target health of the cloud load balancers behind Services, Ingresses and Gateways, in their details and on the Checks page.",
  },
  {
    id: "audit-log",
    label: "Audit log in the timeline",
    defaultOn: false,
    description: "Who changed an object, from the platform's audit log. Billed by the data scanned.",
    planned: true,
  },
];

export const cloudFeatureIds = cloudFeatures.map(({ id }) => id);

export const cloudPurposeLabels: Record<CloudPurpose, string> = {
  ...(Object.fromEntries(cloudFeatures.map(({ id, label }) => [id, label])) as Record<CloudFeature, string>),
  credentials: "Credentials",
  identity: "Identity check",
};
