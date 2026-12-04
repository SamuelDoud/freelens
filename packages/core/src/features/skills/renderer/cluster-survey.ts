/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeApiResource } from "../../../common/rbac";

/** Asks the API for metadata only: names, namespaces, labels and annotations, not whole objects. */
export const metadataOnlyAccept = "application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io,application/json";

export interface SurveyDependencies {
  /** A GET of the cluster's API; `metadataOnly` asks for object metadata without specs. */
  readonly get: (path: string, query: Record<string, string | number>, metadataOnly: boolean) => Promise<unknown>;
  readonly knownResources: () => readonly KubeApiResource[];
  /** The findings of the checks, when they ran. */
  readonly findings: () => Promise<readonly SurveyFinding[]>;
}

export interface SurveyFinding {
  readonly checkId: string;
  readonly title: string;
  readonly severity: string;
  readonly namespace?: string;
}

interface Meta {
  readonly name: string;
  readonly namespace?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>>;
}

interface Listed<Item> {
  readonly items: readonly Item[];
  /** How many there are, when the API says; at least the items read. */
  readonly total: number;
  /** Whether there were more than the items read. */
  readonly partial: boolean;
  /** Whether the API said how many more. */
  readonly counted: boolean;
}

/** The most objects of one kind the survey reads; beyond it, it counts. */
export const maxSurveyItems = 5000;
const pageSize = 500;

const ownerKeyPattern =
  /(^|[./-])(team|owner|owners|contact|squad|tribe|cost-?cent(er|re)|department|business-?unit|part-of)$/i;

const knownTools: readonly {
  readonly name: string;
  readonly pattern: RegExp;
  readonly kind: "metrics" | "logs" | "traces" | "gitops";
}[] = [
  { name: "Prometheus", pattern: /prometheus(?!-node-exporter|-adapter)/, kind: "metrics" },
  { name: "Alertmanager", pattern: /alertmanager/, kind: "metrics" },
  { name: "Grafana", pattern: /grafana(?!-agent)/, kind: "metrics" },
  { name: "Thanos", pattern: /thanos/, kind: "metrics" },
  { name: "Mimir", pattern: /mimir/, kind: "metrics" },
  { name: "VictoriaMetrics", pattern: /victoria-?metrics|vmagent|vmsingle|vmselect/, kind: "metrics" },
  { name: "Datadog", pattern: /datadog/, kind: "metrics" },
  { name: "New Relic", pattern: /newrelic|nri-/, kind: "metrics" },
  { name: "Loki", pattern: /loki/, kind: "logs" },
  { name: "Promtail", pattern: /promtail/, kind: "logs" },
  { name: "Grafana Alloy / Agent", pattern: /alloy|grafana-agent/, kind: "logs" },
  { name: "Fluent Bit", pattern: /fluent-?bit/, kind: "logs" },
  { name: "Fluentd", pattern: /fluentd/, kind: "logs" },
  { name: "Vector", pattern: /^vector(-|$)/, kind: "logs" },
  { name: "Elasticsearch / OpenSearch", pattern: /elasticsearch|opensearch|^es-/, kind: "logs" },
  { name: "Kibana", pattern: /kibana/, kind: "logs" },
  { name: "OpenTelemetry Collector", pattern: /otel|opentelemetry/, kind: "traces" },
  { name: "Tempo", pattern: /tempo/, kind: "traces" },
  { name: "Jaeger", pattern: /jaeger/, kind: "traces" },
  { name: "Argo CD", pattern: /argocd|argo-cd/, kind: "gitops" },
  { name: "Flux", pattern: /flux|source-controller|kustomize-controller|helm-controller/, kind: "gitops" },
];

const top = <Key>(counts: Map<Key, number>, count: number) =>
  [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, count);

const increment = <Key>(counts: Map<Key, number>, key: Key, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);

const about = (listed: Listed<unknown>) =>
  !listed.partial ? `${listed.total}` : listed.counted ? `about ${listed.total}` : `more than ${listed.items.length}`;

const metaOf = (item: unknown): Meta => {
  const metadata = (item as { metadata?: Record<string, unknown> } | undefined)?.metadata ?? {};

  return {
    name: String(metadata.name ?? ""),
    ...(typeof metadata.namespace === "string" ? { namespace: metadata.namespace } : {}),
    ...(metadata.labels ? { labels: metadata.labels as Record<string, string> } : {}),
    ...(metadata.annotations ? { annotations: metadata.annotations as Record<string, string> } : {}),
  };
};

/**
 * A summary of a whole cluster, for writing a skill about it, made of counts, top lists and
 * samples: what it reads is capped per kind, and what it says does not grow with the cluster.
 */
export class ClusterSurvey {
  constructor(private readonly dependencies: SurveyDependencies) {}

  async run(clusterName: string): Promise<string> {
    const resources = this.dependencies.knownResources();
    const served = (kind: string, group: string) =>
      resources.find((resource) => resource.kind === kind && resource.group === group);
    const sections: string[] = [`Survey of the cluster "${clusterName}". Counts are exact unless they say "about".`];
    const section = async (title: string, make: () => Promise<string[]>) => {
      try {
        const lines = await make();

        if (lines.length > 0) sections.push(`## ${title}\n${lines.join("\n")}`);
      } catch (error) {
        sections.push(
          `## ${title}\n(not readable: ${error instanceof Error ? error.message.slice(0, 200) : String(error)})`,
        );
      }
    };

    const workloadKinds = [
      { kind: "Deployment", path: "/apis/apps/v1/deployments" },
      { kind: "StatefulSet", path: "/apis/apps/v1/statefulsets" },
      { kind: "DaemonSet", path: "/apis/apps/v1/daemonsets" },
      { kind: "CronJob", path: "/apis/batch/v1/cronjobs" },
    ];
    const workloads: { kind: string; meta: Meta }[] = [];

    await section("Overview", async () => {
      const version = (await this.dependencies.get("/version", {}, false)) as { gitVersion?: string };
      const nodes = await this.list("/api/v1/nodes", 2000, true);
      const pods = await this.count("/api/v1/pods");
      const pools = new Map<string, number>();
      const roles = new Map<string, number>();
      const zones = new Map<string, number>();

      for (const item of nodes.items) {
        const labels = metaOf(item).labels ?? {};
        const pool =
          labels["karpenter.sh/nodepool"] ??
          labels["eks.amazonaws.com/nodegroup"] ??
          labels["cloud.google.com/gke-nodepool"] ??
          labels["kubernetes.azure.com/agentpool"] ??
          labels["node.kubernetes.io/instance-type"];

        if (pool) increment(pools, pool);
        if (labels["topology.kubernetes.io/zone"]) increment(zones, labels["topology.kubernetes.io/zone"]);

        for (const key of Object.keys(labels).filter((label) => label.startsWith("node-role.kubernetes.io/"))) {
          increment(roles, key.slice("node-role.kubernetes.io/".length) || "(none)");
        }
      }

      return [
        `- Kubernetes ${version.gitVersion ?? "(version unknown)"}`,
        `- Nodes: ${about(nodes)}${
          roles.size
            ? `; roles ${top(roles, 6)
                .map(([role, count]) => `${role} ${count}`)
                .join(", ")}`
            : ""
        }`,
        ...(pools.size
          ? [
              `- Node pools or instance types: ${top(pools, 8)
                .map(([pool, count]) => `${pool} ${count}`)
                .join(", ")}`,
            ]
          : []),
        ...(zones.size
          ? [
              `- Zones: ${top(zones, 8)
                .map(([zone, count]) => `${zone} ${count}`)
                .join(", ")}`,
            ]
          : []),
        `- Pods: ${pods}`,
      ];
    });

    await section("Namespaces", async () => {
      const namespaces = await this.list("/api/v1/namespaces", maxSurveyItems, true);
      const metas = namespaces.items.map(metaOf);
      const prefixes = new Map<string, number>();
      const owners = new Map<string, string[]>();

      for (const meta of metas) {
        increment(prefixes, meta.name.split(/[-_.]/)[0]);

        for (const [key, value] of Object.entries({ ...meta.annotations, ...meta.labels })) {
          if (ownerKeyPattern.test(key) && value && value.length <= 80) {
            const owner = `${key}=${value}`;

            owners.set(owner, [...(owners.get(owner) ?? []), meta.name]);
          }
        }
      }

      const groups = top(prefixes, 15).filter(([, count]) => count > 1);

      return [
        `- ${about(namespaces)} namespaces`,
        ...(groups.length
          ? [`- Groups by name prefix: ${groups.map(([prefix, count]) => `${prefix}-* ${count}`).join(", ")}`]
          : []),
        ...(metas.length <= 40 ? [`- All: ${metas.map((meta) => meta.name).join(", ")}`] : []),
        ...(owners.size
          ? [
              "- Owners from labels and annotations:",
              ...[...owners]
                .sort((a, b) => b[1].length - a[1].length)
                .slice(0, 15)
                .map(
                  ([owner, names]) =>
                    `  - ${owner}: ${names.length} (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""})`,
                ),
            ]
          : ["- No owner or team labels on namespaces."]),
      ];
    });

    await section("Workloads", async () => {
      const lines: string[] = [];
      const perNamespace = new Map<string, number>();
      const labelKeys = new Map<string, number>();
      const managedBy = new Map<string, number>();

      for (const { kind, path } of workloadKinds) {
        const listed = await this.list(path, maxSurveyItems, true);

        lines.push(`- ${kind}: ${about(listed)}`);

        for (const meta of listed.items.map(metaOf)) {
          workloads.push({ kind, meta });
          increment(perNamespace, meta.namespace ?? "");

          for (const key of Object.keys(meta.labels ?? {})) increment(labelKeys, key);

          const manager = meta.labels?.["app.kubernetes.io/managed-by"];

          if (manager) increment(managedBy, manager);
        }
      }

      return [
        ...lines,
        `- Most workloads by namespace: ${top(perNamespace, 20)
          .map(([namespace, count]) => `${namespace} ${count}`)
          .join(", ")}`,
        ...(labelKeys.size
          ? [
              `- Labels in common use: ${top(labelKeys, 12)
                .map(([key, count]) => `${key} (${count})`)
                .join(", ")}`,
            ]
          : []),
        ...(managedBy.size
          ? [
              `- Managed by: ${top(managedBy, 6)
                .map(([manager, count]) => `${manager} ${count}`)
                .join(", ")}`,
            ]
          : []),
      ];
    });

    await section("Networking", async () => {
      const lines: string[] = [];

      if (served("Ingress", "networking.k8s.io")) {
        const ingresses = await this.list("/apis/networking.k8s.io/v1/ingresses", 2000, false);
        const classes = new Map<string, number>();
        const domains = new Map<string, number>();
        const hosts: string[] = [];

        for (const item of ingresses.items as {
          metadata?: Meta;
          spec?: { ingressClassName?: string; rules?: { host?: string }[] };
        }[]) {
          increment(
            classes,
            item.spec?.ingressClassName ?? item.metadata?.annotations?.["kubernetes.io/ingress.class"] ?? "(default)",
          );

          for (const host of (item.spec?.rules ?? [])
            .map((rule) => rule.host)
            .filter((host): host is string => Boolean(host))) {
            increment(domains, host.split(".").slice(-2).join("."));
            if (hosts.length < 15) hosts.push(`${host} (${item.metadata?.namespace})`);
          }
        }

        lines.push(
          `- Ingresses: ${about(ingresses)}; classes ${
            top(classes, 6)
              .map(([name, count]) => `${name} ${count}`)
              .join(", ") || "none"
          }`,
          ...(domains.size
            ? [
                `- Domains: ${top(domains, 10)
                  .map(([domain, count]) => `${domain} ${count}`)
                  .join(", ")}`,
              ]
            : []),
          ...(hosts.length ? [`- Sample hosts: ${hosts.join(", ")}`] : []),
        );
      }

      if (served("HTTPRoute", "gateway.networking.k8s.io")) {
        lines.push(
          `- Gateway API: ${await this.count("/apis/gateway.networking.k8s.io/v1/gateways")} gateways, ${await this.count("/apis/gateway.networking.k8s.io/v1/httproutes")} HTTP routes`,
        );
      }

      lines.push(`- Services: ${await this.count("/api/v1/services")}`);

      return lines;
    });

    await section("Storage", async () => {
      const classes = (await this.list("/apis/storage.k8s.io/v1/storageclasses", 200, false)).items as {
        metadata?: Meta;
        provisioner?: string;
      }[];

      return [
        ...classes.map(
          (item) =>
            `- ${item.metadata?.name}: ${item.provisioner}${item.metadata?.annotations?.["storageclass.kubernetes.io/is-default-class"] === "true" ? " (default)" : ""}`,
        ),
        `- Persistent volume claims: ${await this.count("/api/v1/persistentvolumeclaims")}`,
      ];
    });

    await section("Monitoring, logging and GitOps", async () => {
      const found = new Map<string, string[]>();

      for (const { kind, meta } of workloads) {
        const name = meta.name.toLowerCase();
        const tool = knownTools.find((candidate) => candidate.pattern.test(name));

        if (tool) {
          const places = found.get(tool.name) ?? [];

          if (places.length < 3) places.push(`${kind} ${meta.namespace}/${meta.name}`);
          found.set(tool.name, places);
        }
      }

      const operatorKinds = [
        ["ServiceMonitor", "monitoring.coreos.com", "Prometheus Operator (ServiceMonitor)"],
        ["Application", "argoproj.io", "Argo CD Applications"],
        ["Kustomization", "kustomize.toolkit.fluxcd.io", "Flux Kustomizations"],
        ["HelmRelease", "helm.toolkit.fluxcd.io", "Flux HelmReleases"],
        ["OpenTelemetryCollector", "opentelemetry.io", "OpenTelemetry Operator collectors"],
      ] as const;
      const lines = [...found].map(([tool, places]) => `- ${tool}: ${places.join(", ")}`);

      for (const [kind, group, label] of operatorKinds) {
        const resource = served(kind, group);

        if (resource) {
          lines.push(`- ${label}: ${await this.count(`/apis/${group}/${resource.version}/${resource.apiName}`)}`);
        }
      }

      const applications = served("Application", "argoproj.io");

      if (applications) {
        const repos = new Map<string, number>();

        for (const item of (
          await this.list(`/apis/argoproj.io/${applications.version}/${applications.apiName}`, 500, false)
        ).items as {
          spec?: { source?: { repoURL?: string; path?: string } };
        }[]) {
          if (item.spec?.source?.repoURL) increment(repos, item.spec.source.repoURL);
        }

        if (repos.size)
          lines.push(
            `- Argo CD repositories: ${top(repos, 8)
              .map(([repo, count]) => `${repo} (${count} apps)`)
              .join(", ")}`,
          );
      }

      const gitRepositories = served("GitRepository", "source.toolkit.fluxcd.io");

      if (gitRepositories) {
        const urls = (
          (
            await this.list(
              `/apis/source.toolkit.fluxcd.io/${gitRepositories.version}/${gitRepositories.apiName}`,
              200,
              false,
            )
          ).items as {
            spec?: { url?: string };
          }[]
        )
          .map((item) => item.spec?.url)
          .filter(Boolean);

        if (urls.length) lines.push(`- Flux Git repositories: ${[...new Set(urls)].slice(0, 8).join(", ")}`);
      }

      return lines.length ? lines : ["- No known monitoring, logging or GitOps tool found by name."];
    });

    await section("API groups beyond Kubernetes", async () => {
      const groups = new Map<string, number>();

      for (const resource of resources) {
        if (resource.group.includes(".") && !resource.group.endsWith(".k8s.io")) increment(groups, resource.group);
      }

      return groups.size
        ? [
            `- ${top(groups, 25)
              .map(([group, count]) => `${group} (${count} kinds)`)
              .join(", ")}`,
          ]
        : [];
    });

    await section("Recurring problems (Freelens checks)", async () => {
      const findings = await this.dependencies.findings();
      const byCheck = new Map<
        string,
        { title: string; severity: string; count: number; namespaces: Map<string, number> }
      >();

      for (const finding of findings) {
        const entry = byCheck.get(finding.checkId) ?? {
          title: finding.title,
          severity: finding.severity,
          count: 0,
          namespaces: new Map<string, number>(),
        };

        entry.count += 1;
        if (finding.namespace) increment(entry.namespaces, finding.namespace);
        byCheck.set(finding.checkId, entry);
      }

      return findings.length === 0
        ? ["- The checks find nothing."]
        : [...byCheck.values()]
            .sort((a, b) => b.count - a.count)
            .slice(0, 15)
            .map(
              (entry) =>
                `- ${entry.title} (${entry.severity}): ${entry.count}${
                  entry.namespaces.size
                    ? `, most in ${top(entry.namespaces, 3)
                        .map(([namespace, count]) => `${namespace} ${count}`)
                        .join(", ")}`
                    : ""
                }`,
            );
    });

    return sections.join("\n\n");
  }

  /** How many objects a list has, from one object's page. */
  private async count(path: string): Promise<string> {
    return about(await this.list(path, 1, true));
  }

  private async list(path: string, maxItems: number, metadataOnly: boolean): Promise<Listed<unknown>> {
    const items: unknown[] = [];
    let token: string | undefined;
    let remaining: number | undefined;

    do {
      const page = (await this.dependencies.get(
        path,
        { limit: Math.min(pageSize, maxItems - items.length), ...(token ? { continue: token } : {}) },
        metadataOnly,
      )) as { items?: unknown[]; metadata?: { continue?: string; remainingItemCount?: number } };

      items.push(...(page.items ?? []));
      token = page.metadata?.continue || undefined;
      remaining = page.metadata?.remainingItemCount;
    } while (token && items.length < maxItems);

    const partial = Boolean(token);

    return { items, total: items.length + (partial ? (remaining ?? 0) : 0), partial, counted: remaining !== undefined };
  }
}
