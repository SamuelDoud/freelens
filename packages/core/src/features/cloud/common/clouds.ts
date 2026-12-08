/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export type CloudId = "aws" | "gcp" | "azure";

export const cloudIds: readonly CloudId[] = ["aws", "gcp", "azure"];

export const cloudLabels: Record<CloudId, string> = {
  aws: "AWS",
  gcp: "Google Cloud",
  azure: "Azure",
};

/** A switch of Preferences → Cloud that cloud calls sit behind. */
export type CloudFeature = "history" | "managed-prometheus" | "posture" | "upgrade-insights" | "audit-log";

/** What a call is made for: a feature, or the credentials and the identity check every feature needs first. */
export type CloudPurpose = CloudFeature | "credentials" | "identity";

export interface CloudFeatureInfo {
  readonly id: CloudFeature;
  readonly label: string;
  readonly defaultOn: boolean;
  readonly description: string;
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
    id: "audit-log",
    label: "Audit log in the timeline",
    defaultOn: false,
    description: "Who changed an object, from the platform's audit log. Billed by the data scanned.",
  },
];

export const cloudFeatureIds = cloudFeatures.map(({ id }) => id);

export const cloudPurposeLabels: Record<CloudPurpose, string> = {
  ...(Object.fromEntries(cloudFeatures.map(({ id, label }) => [id, label])) as Record<CloudFeature, string>),
  credentials: "Credentials",
  identity: "Identity check",
};
