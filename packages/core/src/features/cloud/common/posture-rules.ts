/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudPostureReport, PostureNodeGroup } from "./posture";

export type PostureSeverity = "critical" | "warning" | "info";

/** What the finding is about: the cloud cluster, or one of its node groups, add-ons or subnets. */
export interface PostureSubject {
  /** "EKSCluster", "GKECluster", "NodeGroup", "NodePool", "Addon", "Subnet". */
  readonly kind: string;
  readonly name: string;
}

export interface PostureItem {
  readonly subject: PostureSubject;
  readonly message: string;
  readonly severity?: PostureSeverity;
  /** What tells this occurrence from the next one, when the message changes on its own. */
  readonly evidence?: string;
}

export interface PostureRule {
  readonly id: string;
  readonly title: string;
  readonly severity: PostureSeverity;
  readonly remedy: string;
  readonly evaluate: (report: CloudPostureReport, now: number) => readonly PostureItem[];
}

const dayMs = 24 * 60 * 60 * 1000;

/** Standard support ending within this many days is worth a warning: an upgrade takes planning. */
export const supportEndingSoonDays = 90;
/** A node image older than this has missed security fixes; past the second, it is a warning. */
export const imageAgeInfoDays = 90;
export const imageAgeWarningDays = 180;
/** Below these, a subnet's free addresses are too few for the VPC CNI to give new pods theirs. */
export const subnetCriticalIps = 16;
export const subnetWarningIps = 64;
export const subnetWarningShare = 0.1;

const clusterSubject = (report: CloudPostureReport): PostureSubject => ({
  kind: report.provider === "eks" ? "EKSCluster" : "GKECluster",
  name: report.clusterName,
});

const formatDate = (time: number) => new Date(time).toISOString().slice(0, 10);

const minorOf = (version: string | undefined) => {
  const match = /^v?(\d+)\.(\d+)/.exec(version ?? "");

  return match ? { major: Number(match[1]), minor: Number(match[2]) } : undefined;
};

const minorsBehind = (cluster: string | undefined, nodes: string | undefined) => {
  const control = minorOf(cluster);
  const node = minorOf(nodes);

  return control && node && control.major === node.major ? control.minor - node.minor : 0;
};

const issueText = (issues: PostureNodeGroup["issues"]) =>
  issues
    .slice(0, 3)
    .map(({ code, resources }) => (resources > 1 ? `${code} (${resources} resources)` : code))
    .join(", ") + (issues.length > 3 ? ` and ${issues.length - 3} more` : "");

const failedStatus = /FAIL|DEGRADED|ERROR/;

export const postureRules: readonly PostureRule[] = [
  {
    id: "cloud-endpoint-open",
    title: "API endpoint open to the internet",
    severity: "warning",
    remedy:
      "The cluster's API server endpoint takes requests from any address. Limit it to the networks that need it (EKS: publicAccessCidrs, or a private endpoint; GKE: authorized networks), so that only those can try to authenticate.",
    evaluate: (report) =>
      report.endpoint?.publicAccess && report.endpoint.openToInternet
        ? [
            {
              subject: clusterSubject(report),
              message: `The public endpoint accepts requests from ${report.endpoint.publicCidrs.join(", ") || "any address"}`,
            },
          ]
        : [],
  },
  {
    id: "cloud-control-plane-logging",
    title: "Control-plane logs off",
    severity: "info",
    remedy:
      "Without the API server and audit logs, who changed what, and why requests failed, cannot be read after the fact. Turning them on is billed by the platform's log ingestion.",
    evaluate: (report) => {
      const wanted = report.provider === "eks" ? ["api", "audit"] : ["APISERVER"];
      const off = wanted.filter((type) => report.logging?.disabled.includes(type));

      return report.logging && off.length
        ? [{ subject: clusterSubject(report), message: `Control-plane log types off: ${off.join(", ")}` }]
        : [];
    },
  },
  {
    id: "cloud-secrets-encryption",
    title: "Secrets not encrypted with a key of yours",
    severity: "info",
    remedy:
      "The platform encrypts the cluster's data at rest with its own key. Envelope encryption of Secrets with a key you manage (AWS KMS, Cloud KMS) lets you audit and revoke access to them.",
    evaluate: (report) =>
      report.secretsEncryptedWithOwnKey === false
        ? [{ subject: clusterSubject(report), message: "Secrets use the platform's default encryption" }]
        : [],
  },
  {
    id: "cloud-version-support",
    title: "Kubernetes version support ending or ended",
    severity: "warning",
    remedy:
      "Upgrade the control plane to a version in standard support. EKS bills a cluster in extended support at six times the standard hourly rate; GKE's Extended channel bills its extended period too; a version past all support is upgraded by the platform on its own schedule.",
    evaluate: (report, now) => {
      const version = report.version;

      if (!version) {
        return [];
      }

      const subject = clusterSubject(report);

      if (version.support === "unsupported") {
        return [
          {
            subject,
            severity: "critical",
            message: `Kubernetes ${version.current} is out of support`,
            evidence: "unsupported",
          },
        ];
      }

      if (version.support === "extended") {
        const ends = version.endOfExtendedSupport ? `, which ends ${formatDate(version.endOfExtendedSupport)}` : "";

        return [
          {
            subject,
            message:
              report.provider === "eks"
                ? `Kubernetes ${version.current} is in extended support, billed at the extended hourly rate${ends}`
                : `Kubernetes ${version.current} is in its extended support period${ends}`,
            evidence: "extended",
          },
        ];
      }

      const end = version.endOfStandardSupport;

      if (version.support === "standard" && end !== undefined && end - now < supportEndingSoonDays * dayMs) {
        const after =
          version.extendedSupportPolicy === false
            ? "the cluster is then upgraded automatically"
            : "the cluster then goes to extended support, billed at a higher rate";

        return [
          {
            subject,
            message: `Standard support of Kubernetes ${version.current} ends ${formatDate(end)}; ${after}`,
            evidence: `ending ${formatDate(end)}`,
          },
        ];
      }

      return [];
    },
  },
  {
    id: "cloud-upgrades-paused",
    title: "Automatic upgrades paused",
    severity: "info",
    remedy:
      "The platform is not upgrading the cluster on its own, because of a maintenance exclusion, a disruption budget or the absence of a release channel. Check that this is intended, or the cluster falls behind its support.",
    evaluate: (report) => {
      const upgrades = report.upgrades;

      if (!upgrades) {
        return [];
      }

      const items: PostureItem[] = [];

      if (!upgrades.releaseChannel || upgrades.releaseChannel === "UNSPECIFIED") {
        items.push({ subject: clusterSubject(report), message: "The cluster is on no release channel" });
      }

      if (upgrades.paused) {
        items.push({
          subject: clusterSubject(report),
          message: `Automatic upgrades are paused${upgrades.pausedReasons.length ? `: ${upgrades.pausedReasons.join(", ")}` : ""}`,
        });
      }

      return items;
    },
  },
  {
    id: "cloud-health-issues",
    title: "Cluster health issues reported by the platform",
    severity: "warning",
    remedy:
      "The platform reports a problem with the cluster's own resources, such as a missing IAM role, subnet or security group. The message names what to fix; the platform's console has the details.",
    evaluate: (report) => [
      ...(report.status && failedStatus.test(report.status)
        ? [
            {
              subject: clusterSubject(report),
              severity: "critical" as const,
              message: `The cluster's status is ${report.status}`,
            },
          ]
        : []),
      ...report.healthIssues.map((issue) => ({
        subject: clusterSubject(report),
        message: `${issue.code}: ${issue.message}${issue.resources > 1 ? ` (${issue.resources} resources)` : ""}`,
        evidence: issue.code,
      })),
    ],
  },
  {
    id: "cloud-addon-unhealthy",
    title: "Add-on degraded or failed",
    severity: "warning",
    remedy:
      "An EKS add-on reports a failure or health issues. Its health issues name the cause, often a conflict with fields set outside EKS or a missing IAM permission of its service account.",
    evaluate: (report) =>
      (report.addons ?? []).flatMap((addon) =>
        (addon.status && failedStatus.test(addon.status)) || addon.issues.length
          ? [
              {
                subject: { kind: "Addon", name: addon.name },
                severity: addon.status && /FAIL/.test(addon.status) ? ("critical" as const) : undefined,
                message: `${addon.name} ${addon.version ?? ""} is ${addon.status ?? "reporting issues"}${addon.issues.length ? `: ${issueText(addon.issues)}` : ""}`,
                evidence: `${addon.status} ${addon.issues.map(({ code }) => code).join(",")}`,
              },
            ]
          : [],
      ),
  },
  {
    id: "cloud-addon-behind",
    title: "Add-on update available",
    severity: "info",
    remedy:
      "A newer version of the add-on is compatible with the cluster's Kubernetes version. Add-on updates carry fixes, and an add-on too far behind can block the next control-plane upgrade.",
    evaluate: (report) =>
      (report.addons ?? []).flatMap((addon) =>
        addon.newerVersion
          ? [
              {
                subject: { kind: "Addon", name: addon.name },
                message: `${addon.name} ${addon.version ?? "?"} can be updated to ${addon.newerVersion}`,
                evidence: addon.newerVersion,
              },
            ]
          : [],
      ),
  },
  {
    id: "cloud-node-group-unhealthy",
    title: "Node group degraded",
    severity: "warning",
    remedy:
      "A managed node group or node pool reports a failure or health issues, such as instances that fail to join or an exhausted capacity. Its health issues name the cause.",
    evaluate: (report) =>
      (report.nodeGroups ?? []).flatMap((group) =>
        (group.status && failedStatus.test(group.status)) || group.issues.length
          ? [
              {
                subject: { kind: group.kind, name: group.name },
                message: `${group.name} is ${group.status ?? "reporting issues"}${group.issues.length ? `: ${issueText(group.issues)}` : ""}`,
                evidence: `${group.status} ${group.issues.map(({ code }) => code).join(",")}`,
              },
            ]
          : [],
      ),
  },
  {
    id: "cloud-node-group-behind",
    title: "Node group behind the control plane",
    severity: "info",
    remedy:
      "The node group runs an older Kubernetes version than the control plane. Upgrade it before the next control-plane upgrade: the version skew policy allows nodes at most three minor versions behind.",
    evaluate: (report) =>
      (report.nodeGroups ?? []).flatMap((group) => {
        const behind = minorsBehind(report.version?.current, group.kubernetesVersion);

        return behind > 0
          ? [
              {
                subject: { kind: group.kind, name: group.name },
                severity: behind >= 3 ? ("warning" as const) : undefined,
                message: `${group.name} runs Kubernetes ${group.kubernetesVersion}, ${behind} minor ${behind === 1 ? "version" : "versions"} behind the control plane's ${report.version?.current}`,
              },
            ]
          : [];
      }),
  },
  {
    id: "cloud-node-image-age",
    title: "Old node image",
    severity: "info",
    remedy:
      "The node group's image was built long ago and lacks the security fixes of newer ones. Update the node group to the latest image release of its Kubernetes version.",
    evaluate: (report, now) =>
      (report.nodeGroups ?? []).flatMap((group) => {
        if (group.imageBuiltAt === undefined) {
          return [];
        }

        const days = Math.floor((now - group.imageBuiltAt) / dayMs);

        return days >= imageAgeInfoDays
          ? [
              {
                subject: { kind: group.kind, name: group.name },
                severity: days >= imageAgeWarningDays ? ("warning" as const) : undefined,
                message: `${group.name}'s image ${group.imageRelease ?? ""} was built ${formatDate(group.imageBuiltAt)}, over ${days >= imageAgeWarningDays ? imageAgeWarningDays : imageAgeInfoDays} days ago`,
                evidence: group.imageRelease,
              },
            ]
          : [];
      }),
  },
  {
    id: "cloud-ip-capacity",
    title: "Few free IP addresses for pods",
    severity: "warning",
    remedy:
      "The VPC CNI gives each pod an address of its node's subnet (EKS), and GKE reserves a block of the pod range for each node. When they run out, new pods and nodes cannot start. Add subnets or a secondary range, or turn on prefix delegation.",
    evaluate: (report) => [
      ...(report.subnets ?? []).flatMap((subnet) => {
        if (subnet.availableIps === undefined) {
          return [];
        }

        const low =
          subnet.availableIps < subnetWarningIps ||
          (subnet.totalIps !== undefined && subnet.availableIps < subnet.totalIps * subnetWarningShare);

        return low
          ? [
              {
                subject: { kind: "Subnet", name: subnet.id },
                severity: subnet.availableIps < subnetCriticalIps ? ("critical" as const) : undefined,
                message: `${subnet.id}${subnet.zone ? ` (${subnet.zone})` : ""} has ${subnet.availableIps} free addresses${subnet.totalIps ? ` of ${subnet.totalIps}` : ""}`,
                evidence: subnet.availableIps < subnetCriticalIps ? "critical" : "low",
              },
            ]
          : [];
      }),
      ...(report.podRangeUtilization !== undefined && report.podRangeUtilization >= 0.8
        ? [
            {
              subject: clusterSubject(report),
              severity: report.podRangeUtilization >= 0.95 ? ("critical" as const) : undefined,
              message: `${Math.round(report.podRangeUtilization * 100)}% of the pod address range is reserved for nodes`,
              evidence: report.podRangeUtilization >= 0.95 ? "critical" : "high",
            },
          ]
        : []),
    ],
  },
];
