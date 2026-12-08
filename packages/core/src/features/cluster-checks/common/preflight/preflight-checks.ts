/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { builtinCheckById } from "../all-checks";
import { byLabel, conditionOf, labelKey, raw } from "../checks/shared";
import { isLoaded } from "../finding";
import { matchesSelector } from "../label-selector";
import { addonKinds, splitImage } from "./addons";
import { lastAppliedApiVersion } from "./api-usage";
import { cloudInsightsCheck } from "./cloud-insights";
import { formatMinorVersion, isAtLeast, minorsBetween, parseMinorVersion } from "./kubernetes-version";
import { removedBy } from "./removed-apis";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition } from "../finding";
import type { DeprecatedApiRequest, ManifestObject } from "./api-usage";
import type { CloudInsightInputs } from "./cloud-insights";
import type { MinorVersion } from "./kubernetes-version";

/** An object that a Helm release's manifest declares, and the Secret or ConfigMap that holds the release. */
export interface HelmUse {
  readonly holder: KubeObject;
  readonly release: string;
  readonly revision: number;
  readonly object: ManifestObject;
}

/** What the preflight reads beyond the lists of the other checks. */
export interface PreflightInputs extends CloudInsightInputs {
  readonly target: MinorVersion;
  /** The version the cluster runs, when it said so. */
  readonly clusterVersion?: MinorVersion;
  readonly helmUses: readonly HelmUse[];
  /** The API server's record of requests to deprecated APIs; undefined when /metrics cannot be read. */
  readonly deprecatedApiRequests?: readonly DeprecatedApiRequest[];
  readonly apiServices: readonly KubeObject[];
  readonly persistentVolumes: readonly KubeObject[];
  readonly podSecurityPolicies: readonly KubeObject[];
}

export type PreflightCheck = CheckDefinition<PreflightInputs>;

/** A stand-in for what has no object in the cluster, such as a deprecated API the API server saw requests to. */
const apiRequestSubject = (api: string): KubeObject =>
  ({
    kind: "APIRequest",
    selfLink: "",
    metadata: { name: api, uid: `api-request:${api}` },
  }) as unknown as KubeObject;

/** What the Kubernetes version skew policy allows a node's kubelet and kube-proxy to lag behind the API server. */
const supportedMinorsBehind = 3;

/** Volume plugins of the kubelet that a release removed, with the release that did. Not every removal: the ones that can be read off objects. */
const removedVolumePlugins: readonly { field: string; removedIn: string }[] = [
  { field: "flocker", removedIn: "1.25" },
  { field: "quobyte", removedIn: "1.25" },
  { field: "storageos", removedIn: "1.25" },
  { field: "glusterfs", removedIn: "1.26" },
  { field: "awsElasticBlockStore", removedIn: "1.27" },
  { field: "cephfs", removedIn: "1.31" },
  { field: "rbd", removedIn: "1.31" },
];

const removedPluginsFor = (target: MinorVersion) =>
  removedVolumePlugins.filter(({ removedIn }) => isAtLeast(target, parseMinorVersion(removedIn)!));

/** The lists whose objects carry the annotation of `kubectl apply`. */
const appliedLists = (inputs: PreflightInputs): readonly (readonly KubeObject[])[] => [
  inputs.deployments,
  inputs.statefulSets,
  inputs.daemonSets,
  inputs.cronJobs,
  inputs.services,
  inputs.ingresses,
  inputs.ingressClasses,
  inputs.horizontalPodAutoscalers,
  inputs.podDisruptionBudgets,
  inputs.networkPolicies,
  inputs.validatingWebhookConfigurations,
  inputs.mutatingWebhookConfigurations,
  inputs.configMaps,
  inputs.secrets,
  inputs.apiServices,
  inputs.podSecurityPolicies,
];

const podTemplateWorkloads = (inputs: PreflightInputs): KubeObject[] => [
  ...inputs.deployments,
  ...inputs.statefulSets,
  ...inputs.daemonSets,
];

/** What reads a node's status, one finding for all the nodes that share a value, on the first of them. */
const groupNodes = (nodes: readonly KubeObject[], valueOf: (node: KubeObject) => string | undefined) => {
  const groups = new Map<string, KubeObject[]>();

  for (const node of nodes) {
    const value = valueOf(node);

    if (value) {
      const group = groups.get(value);

      if (group) group.push(node);
      else groups.set(value, [node]);
    }
  }

  return groups;
};

const nodeList = (nodes: readonly KubeObject[]) =>
  nodes.length === 1
    ? nodes[0].metadata.name
    : `${nodes
        .slice(0, 3)
        .map((node) => node.metadata.name)
        .join(", ")}${nodes.length > 3 ? ` and ${nodes.length - 3} more` : ""}`;

const skewChecks = (
  component: "kubelet" | "kube-proxy",
  field: "kubeletVersion" | "kubeProxyVersion",
): PreflightCheck => ({
  id: `preflight-${component}-skew`,
  title: `${component === "kubelet" ? "Kubelet" : "kube-proxy"} too old for the target version`,
  severity: "critical",
  remedy: `A ${component} may be at most ${supportedMinorsBehind} minor versions behind the API server, and never ahead of it. Upgrade the nodes listed to a newer ${component} before upgrading the control plane, or the upgraded cluster is outside the supported skew.`,
  run: ({ nodes, target }, finding) =>
    [...groupNodes(nodes, (node) => raw(node).status?.nodeInfo?.[field]).entries()].flatMap(([version, group]) => {
      const minor = parseMinorVersion(version);

      if (!minor) {
        return [];
      }

      const behind = minorsBetween(minor, target);

      if (behind < supportedMinorsBehind) {
        return [];
      }

      return [
        finding(
          group[0],
          `${component} ${version} on ${nodeList(group)} would be ${behind} minor versions behind ${formatMinorVersion(target)}`,
          behind > supportedMinorsBehind ? "critical" : "warning",
        ),
      ];
    }),
});

const addonCheck: PreflightCheck = {
  id: "preflight-addons",
  title: "Add-on to verify against the target version",
  severity: "info",
  remedy:
    "Add-ons such as DNS, the network plugin, the ingress controller and storage drivers each support a range of Kubernetes versions. Open the compatibility page of each, and upgrade the add-on first when the target version is outside its range.",
  run: ({ deployments, daemonSets, statefulSets, target }, finding) =>
    [...deployments, ...daemonSets, ...statefulSets].flatMap((workload) => {
      const containers: { image?: string }[] = raw(workload).spec?.template?.spec?.containers ?? [];
      const seen = new Set<string>();

      return containers.flatMap(({ image }) => {
        if (!image) {
          return [];
        }

        const { repository, tag } = splitImage(image);
        const addon = addonKinds.find((kind) => kind.matches(repository, workload.metadata.name));

        if (!addon || seen.has(addon.id)) {
          return [];
        }

        seen.add(addon.id);

        return [
          finding(
            workload,
            `${addon.name} ${tag ?? "(image pinned by digest)"}: confirm it supports Kubernetes ${formatMinorVersion(target)}, ${addon.compatibilityDocs}`,
            undefined,
            image,
          ),
        ];
      });
    }),
};

export const preflightOwnChecks: readonly PreflightCheck[] = [
  {
    id: "preflight-removed-api-applied",
    title: "Objects applied with an API version the target removes",
    severity: "critical",
    remedy:
      "The last `kubectl apply` of these objects used an API version that the target Kubernetes no longer serves, so applying the same manifest again fails after the upgrade, and tools that read it break. Update the manifest in your repository to the version named, and apply it before upgrading.",
    run: (inputs, finding) =>
      appliedLists(inputs).flatMap((list) =>
        list.flatMap((object) => {
          const apiVersion = lastAppliedApiVersion(object);
          const removed = apiVersion ? removedBy(apiVersion, object.kind, inputs.target) : undefined;

          return removed
            ? [
                finding(
                  object,
                  `Applied as ${apiVersion}, removed in ${removed.removedIn}: use ${removed.replacement}`,
                  undefined,
                  apiVersion,
                ),
              ]
            : [];
        }),
      ),
  },
  {
    id: "preflight-removed-api-helm",
    title: "Helm releases with an API version the target removes",
    severity: "critical",
    remedy:
      "A deployed Helm release renders objects in an API version that the target Kubernetes no longer serves, and its next upgrade or rollback fails. Upgrade the chart to a version that renders the replacement, or use helm mapkubeapis to rewrite the release record, before upgrading the cluster.",
    run: ({ helmUses, target }, finding) =>
      helmUses.flatMap(({ holder, release, revision, object }) => {
        const removed = removedBy(object.apiVersion, object.kind, target);

        return removed
          ? [
              finding(
                holder,
                `Release ${release} (revision ${revision}) has ${object.kind} ${object.name} as ${object.apiVersion}, removed in ${removed.removedIn}: use ${removed.replacement}`,
                undefined,
                `${release}/${revision}/${object.kind}/${object.name}`,
              ),
            ]
          : [];
      }),
  },
  {
    id: "preflight-removed-api-requests",
    title: "Clients still calling APIs the target removes",
    severity: "critical",
    remedy:
      "The API server's own record (the apiserver_requested_deprecated_apis metric) shows requests to an API version that the target removes. Some client, a controller or a script, calls it and fails after the upgrade: find it in the API server's audit log, and update it.",
    run: ({ deprecatedApiRequests, target }, finding) =>
      (deprecatedApiRequests ?? []).flatMap((request) => {
        const removedIn = parseMinorVersion(request.removedRelease);

        if (!removedIn || !isAtLeast(target, removedIn)) {
          return [];
        }

        const api = `${request.group ? `${request.group}/` : ""}${request.version}`;

        return [
          finding(
            apiRequestSubject(`${api}/${request.resource}`),
            `Requests to ${api} ${request.resource}, removed in ${request.removedRelease}`,
          ),
        ];
      }),
  },
  {
    id: "preflight-pod-security-policy",
    title: "PodSecurityPolicy removed by the target version",
    severity: "critical",
    remedy:
      "PodSecurityPolicy is removed in Kubernetes 1.25. Admission by these policies ends, and with it the restrictions they enforce. Move to Pod Security Admission, or a policy engine, before upgrading.",
    run: ({ podSecurityPolicies, target }, finding) =>
      isAtLeast(target, { major: 1, minor: 25 })
        ? podSecurityPolicies.map((policy) => finding(policy, "A PodSecurityPolicy, which the target no longer serves"))
        : [],
  },
  {
    id: "preflight-removed-volume-plugin",
    title: "Volume plugin the target removes",
    severity: "critical",
    remedy:
      "The kubelet of the target version no longer has the in-tree volume plugin these objects use, so the volumes cannot be attached after the upgrade. Move the data to a CSI driver, and the objects to its volumes, before upgrading.",
    run: (inputs, finding) => {
      const removed = removedPluginsFor(inputs.target);

      if (removed.length === 0) {
        return [];
      }

      const volumesOf = (object: KubeObject): Record<string, unknown>[] =>
        object.kind === "PersistentVolume"
          ? [raw(object).spec ?? {}]
          : (raw(object).spec?.template?.spec?.volumes ?? []);

      return [...inputs.persistentVolumes, ...podTemplateWorkloads(inputs)].flatMap((object) => {
        const plugins = new Set(
          volumesOf(object).flatMap((volume) =>
            removed
              .filter(({ field }) => volume[field] !== undefined)
              .map(({ field, removedIn }) => `${field} (removed in ${removedIn})`),
          ),
        );

        return plugins.size ? [finding(object, `Uses the volume plugin ${[...plugins].join(", ")}`)] : [];
      });
    },
  },
  {
    id: "preflight-dockershim",
    title: "Nodes running Docker Engine through dockershim",
    severity: "critical",
    remedy:
      "Kubernetes 1.24 removed dockershim: a kubelet cannot use Docker Engine directly any more. Move the nodes to containerd or CRI-O (or install cri-dockerd) before upgrading.",
    run: ({ nodes, target }, finding) =>
      isAtLeast(target, { major: 1, minor: 24 })
        ? [
            ...groupNodes(nodes, (node) =>
              (raw(node).status?.nodeInfo?.containerRuntimeVersion ?? "").startsWith("docker://")
                ? "docker"
                : undefined,
            ).values(),
          ].map((group) => finding(group[0], `${nodeList(group)} run Docker Engine through dockershim`))
        : [],
  },
  skewChecks("kubelet", "kubeletVersion"),
  skewChecks("kube-proxy", "kubeProxyVersion"),
  {
    id: "preflight-apiservice-unavailable",
    title: "APIService whose backend is unavailable",
    severity: "critical",
    remedy:
      "An aggregated API (metrics-server, for example) does not answer. It slows API discovery, blocks namespace deletion and shows up as errors during an upgrade. Fix or remove it first.",
    run: ({ apiServices }, finding) =>
      apiServices.flatMap((apiService) => {
        const available = conditionOf(apiService, "Available");

        return raw(apiService).spec?.service && available && available.status !== "True"
          ? [finding(apiService, `Not available: ${available.reason ?? ""} ${available.message ?? ""}`.trim())]
          : [];
      }),
  },
  {
    id: "preflight-webhook-no-ready-backend",
    title: "Admission webhook whose backend has no ready pod",
    severity: "critical",
    remedy:
      "The pods behind the webhook's Service are not ready, so every request it matches is refused when its failurePolicy is Fail, which blocks the workloads an upgrade restarts. Get the backend ready, or remove the webhook, before upgrading.",
    run: (inputs, finding) => {
      if (!isLoaded(inputs, "services") || !isLoaded(inputs, "pods")) {
        return [];
      }

      const serviceByName = new Map(
        inputs.services.map((service) => [`${service.metadata.namespace}/${service.metadata.name}`, service]),
      );
      const podsByLabel = byLabel(inputs.pods);

      return [...inputs.validatingWebhookConfigurations, ...inputs.mutatingWebhookConfigurations].flatMap(
        (configuration) =>
          ((raw(configuration) as any).webhooks ?? []).flatMap((webhook: any) => {
            const reference = webhook.clientConfig?.service;
            const service = reference && serviceByName.get(`${reference.namespace}/${reference.name}`);
            const selector = service
              ? (raw(service).spec?.selector as Partial<Record<string, string>> | undefined)
              : undefined;

            if (!selector || Object.keys(selector).length === 0) {
              return [];
            }

            const [key, value] = Object.entries(selector)[0];
            const selected = (podsByLabel.get(labelKey(service.metadata.namespace, key, value)) ?? []).filter((pod) =>
              matchesSelector({ matchLabels: selector }, pod.metadata.labels),
            );
            const ready = selected.some((pod) => conditionOf(pod, "Ready")?.status === "True");

            return ready
              ? []
              : [
                  finding(
                    configuration,
                    `Webhook ${webhook.name}: no ready pod behind ${reference.namespace}/${reference.name} (failurePolicy ${webhook.failurePolicy ?? "Fail"})`,
                    webhook.failurePolicy === "Ignore" ? "warning" : "critical",
                  ),
                ];
          }),
      );
    },
  },
  addonCheck,
];

/** Every check the preflight runs: its own, and the always-on checks about what blocks an upgrade. */
export const preflightChecks: readonly PreflightCheck[] = [
  ...preflightOwnChecks,
  cloudInsightsCheck,
  ...["pdb-blocks-evictions", "webhook-missing-service"].flatMap((id) => {
    const check = builtinCheckById.get(id);

    return check ? [check] : [];
  }),
];

export const preflightCheckIds: ReadonlySet<string> = new Set(preflightChecks.map((check) => check.id));
