/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getDiForUnitTesting } from "../../../main/getDiForUnitTesting";
import { buildHealthReport } from "../main/engine/health-report";
import { ControlPlaneMonitor } from "../main/engine/monitor";
import { reduceStreamInProcess } from "../main/engine/reduce-stream";
import { ApfDumpSourceRunner } from "../main/sources/apf-dump";
import { HealthSourceRunner } from "../main/sources/k8s-health";
import { PrometheusSourceRunner } from "../main/sources/k8s-prometheus";
import { genericPermissions } from "../providers/generic/common/generic-permissions";
import { catalogIds, isCatalogId } from "./catalog";
import { selectProvider } from "./detection";
import { formatHealthReport } from "./health-text";
import { controlPlaneProviderInjectionToken } from "./provider";

import type { ClusterFetch, SourceResult, SourceRunner } from "../main/sources/source-runner";
import type { DetectionSignals, Mapping, PermissionRequirement, SourceDefinition, SourceKind } from "./provider";

const providers = getDiForUnitTesting().injectMany(controlPlaneProviderInjectionToken);

const fixtures = import.meta.glob<string>("../providers/*/__fixtures__/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
});

const fixturesOf = (providerId: string, folder: string) =>
  Object.entries(fixtures)
    .filter(([path]) => path.startsWith(`../providers/${providerId}/__fixtures__/${folder}/`))
    .map(([path, text]) => ({ name: path.split("/").pop()!, text }));

const fixtureText = (providerId: string, file: string) => {
  const text = fixtures[`../providers/${providerId}/__fixtures__/${file}`];

  if (text === undefined) throw new Error(`No fixture ${file} for ${providerId}`);

  return text;
};

interface DetectionFixture {
  readonly description: string;
  readonly signals: DetectionSignals;
  readonly expected: {
    readonly provider: string;
    readonly identity?: Record<string, string>;
    readonly conflict?: string[];
    readonly cloud?: string;
  };
}

interface NormalizationFixture {
  readonly source: string;
  /** Files of `__fixtures__/`, the responses of consecutive samples. */
  readonly samples: readonly string[];
  readonly secondsApart: number;
  /** How many times the source runs over the samples; one per sample by default. */
  readonly runs?: number;
  /** The file under `__fixtures__/expected/` with the normalized values of the last sample. */
  readonly expected: string;
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const guide = readFileSync(path.join(repositoryRoot, "docs/cloud-providers.md"), "utf8");

/** The section of the guide about a provider: from its heading to the next one of the same level. */
const guideSection = (providerId: string) => {
  const titles: Record<string, string> = {
    generic: "Generic Kubernetes",
    eks: "Amazon EKS",
    gke: "Google GKE",
    aks: "Azure AKS",
  };
  const title = titles[providerId] ?? providerId;
  const start = guide.search(new RegExp(`^## ${title}`, "m"));

  if (start < 0) return "";

  const end = guide.indexOf("\n## ", start + 3);

  return guide.slice(start, end < 0 ? undefined : end);
};

const mappingKindsBySource: Record<SourceKind, readonly Mapping["kind"][]> = {
  "k8s-prometheus": ["prom", "apf-dump"],
  "k8s-health": ["health"],
  "k8s-objects": ["objects"],
  cloudwatch: ["cloudwatch"],
  "gcm-promql": ["promql"],
  "prometheus-http": ["promql"],
  "azure-metrics": ["azure"],
};

/** Read operations only: Get, List, Describe, Query, the viewer roles, and assuming the kubeconfig's role. */
const readOnlyCloudAction =
  /^(?:[a-z0-9-]+:(?:Get|List|Describe|Query|BatchGet)[A-Za-z]*|sts:AssumeRole|roles\/[a-zA-Z.]*(?:[vV]iewer|Reader)|[a-z]+(?:\.[a-zA-Z]+)+\.(?:get|list)|Monitoring Reader)$/;

const permissionTerms = (permission: PermissionRequirement): string[] =>
  permission.kind === "rbac"
    ? [...(permission.rule.nonResourceURLs ?? []), ...(permission.rule.resources ?? [])]
    : [permission.action];

const runnerOf = (source: SourceDefinition): SourceRunner => {
  switch (source.kind) {
    case "k8s-prometheus":
      return source.format === "apf-csv" ? new ApfDumpSourceRunner(source) : new PrometheusSourceRunner(source);
    case "k8s-health":
      return new HealthSourceRunner(source);
    default:
      throw new Error(`No fixture runner for ${source.kind}`);
  }
};

/** Serves fixture texts as responses, one per request, in order. */
const fixtureFetch =
  (texts: string[]): ClusterFetch =>
  async () => {
    const text = texts.shift() ?? "";

    return new Response(text, { status: 200 }) as never;
  };

const round = (value: number) => Number(value.toPrecision(6));

const normalized = (result: SourceResult) => ({
  values: Object.fromEntries(
    [...result.metrics]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, metric]) => [
        id,
        {
          ...Object.fromEntries(
            [...metric.values]
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, { value }]) => [key, round(value)]),
          ),
          ...(metric.checks ? { checks: metric.checks.map(({ name, ok }) => `${ok ? "+" : "-"}${name}`) } : {}),
        },
      ]),
  ),
  missing: Object.fromEntries(
    [...result.missing].sort(([left], [right]) => left.localeCompare(right)).map(([id, { reason }]) => [id, reason]),
  ),
});

describe("control-plane providers", () => {
  it("include the generic provider", () => {
    expect(providers.map(({ id }) => id)).toContain("generic");
  });

  it("have unique ids", () => {
    expect(new Set(providers.map(({ id }) => id)).size).toBe(providers.length);
  });
});

describe.each(providers.map((provider) => [provider.id, provider] as const))(
  "the %s provider",
  (providerId, provider) => {
    it("maps every catalog metric, or says why it cannot", () => {
      const mapped = new Set(provider.sources.flatMap((source) => Object.keys(source.mappings)));
      const unexplained = catalogIds.filter((id) => !mapped.has(id) && !provider.notExposed[id]);

      expect(unexplained).toEqual([]);
    });

    it("never calls a metric it maps not exposed", () => {
      const mapped = new Set(provider.sources.flatMap((source) => Object.keys(source.mappings)));

      expect(Object.keys(provider.notExposed).filter((id) => mapped.has(id))).toEqual([]);
    });

    it("maps and explains only catalog metrics", () => {
      const named = [
        ...provider.sources.flatMap((source) => Object.keys(source.mappings)),
        ...Object.keys(provider.notExposed),
      ];

      expect(named.filter((id) => !isCatalogId(id))).toEqual([]);
    });

    it("gives each source mappings its kind can read", () => {
      const wrong = provider.sources.flatMap((source) =>
        Object.entries(source.mappings)
          .filter(([, mapping]) => !mappingKindsBySource[source.kind].includes(mapping!.kind))
          .map(([id]) => `${source.id}:${id}`),
      );

      expect(wrong).toEqual([]);
    });

    it("has unique source ids", () => {
      expect(new Set(provider.sources.map(({ id }) => id)).size).toBe(provider.sources.length);
    });

    it("lists every permission its sources need", () => {
      const missing = provider.sources
        .flatMap((source) => source.requires.permissions)
        .filter((permission) => !provider.permissions.includes(permission));

      expect(missing).toEqual([]);
    });

    it("documents every permission in its section of the guide", () => {
      const undocumented = provider.permissions.flatMap((permission) => {
        const section = guideSection(genericPermissions.includes(permission) ? "generic" : providerId);

        return permissionTerms(permission).filter((term) => !section.includes(term));
      });

      expect(guideSection(providerId)).not.toBe("");
      expect(undocumented).toEqual([]);
    });

    it("asks the cloud for read operations only", () => {
      const writes = provider.permissions
        .filter((permission) => permission.kind === "cloud")
        .map((permission) => (permission.kind === "cloud" ? permission.action : ""))
        .filter((action) => !readOnlyCloudAction.test(action));

      expect(writes).toEqual([]);
    });

    it("names its documentation", () => {
      expect(provider.docs.length).toBeGreaterThan(0);
      expect(provider.docs.every(({ url }) => url.startsWith("https://"))).toBe(true);
    });

    const detectionFixtures = fixturesOf(providerId, "detection");

    it("has detection fixtures", () => {
      expect(detectionFixtures.length).toBeGreaterThan(0);
    });

    it.each(detectionFixtures.map(({ name, text }) => [name, JSON.parse(text) as DetectionFixture] as const))(
      "detects %s",
      (name, fixture) => {
        const selection = selectProvider(providers, fixture.signals);

        expect(selection.provider.id).toBe(fixture.expected.provider);
        expect(selection.detection.identity ?? {}).toMatchObject(fixture.expected.identity ?? {});

        if (fixture.expected.conflict) {
          expect([...(selection.conflict ?? [])].sort()).toEqual(fixture.expected.conflict);
        }

        if (fixture.expected.cloud) {
          expect(selection.cloudHint?.cloud).toBe(fixture.expected.cloud);
        }
      },
    );

    it.each(
      fixturesOf(providerId, "normalization").map(
        ({ name, text }) => [name, JSON.parse(text) as NormalizationFixture] as const,
      ),
    )("normalizes the recorded %s", async (name, fixture) => {
      const source = provider.sources.find(({ id }) => id === fixture.source)!;
      const runner = runnerOf(source);
      const responses = fixture.samples.map((file) => fixtureText(providerId, file));
      const fetch = fixtureFetch([...responses, ...responses]);
      let now = 1_800_000_000_000;
      let result: SourceResult | undefined;

      for (let run = 0; run < (fixture.runs ?? fixture.samples.length); run += 1) {
        result = await runner.run({
          fetch,
          reduce: reduceStreamInProcess,
          now: () => now,
          signal: new AbortController().signal,
        });
        now += fixture.secondsApart * 1000;
      }

      await expect(`${JSON.stringify(normalized(result!), null, 2)}\n`).toMatchFileSnapshot(
        `../providers/${providerId}/__fixtures__/expected/${fixture.expected}`,
      );
    });

    it("keeps account ids, ARNs and profile names out of the AI tool's text", async () => {
      const withIdentity = fixturesOf(providerId, "detection")
        .map(({ text }) => JSON.parse(text) as DetectionFixture)
        .map((fixture) => selectProvider(providers, fixture.signals))
        .filter(({ provider: selected }) => selected.id === providerId);

      for (const selection of withIdentity) {
        const responses: Record<string, string> = {
          "/metrics": fixtureText("generic", "k8s/homelab-2.prom"),
          "/readyz?verbose": fixtureText("generic", "k8s/homelab-readyz.txt"),
        };
        let now = 1_800_000_000_000;
        const monitor = new ControlPlaneMonitor({
          selection,
          fetch: async (path) =>
            (path in responses ? new Response(responses[path]) : new Response("forbidden", { status: 403 })) as never,
          reduce: reduceStreamInProcess,
          runnerFactories: [
            { kind: "k8s-prometheus", create: runnerOf },
            { kind: "k8s-health", create: runnerOf },
          ],
          now: () => now,
          wait: async (ms) => {
            now += ms;
          },
        });

        await monitor.sampleForReport();

        const text = formatHealthReport(buildHealthReport(monitor, "1h", undefined, now));

        expect(text).toContain("Requests");
        const { account, profile, roleArn, project } = selection.detection.identity ?? {};
        const secrets = [account, profile, roleArn, project, "arn:"].filter((secret): secret is string =>
          Boolean(secret),
        );

        expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
        monitor.dispose();
      }
    });
  },
);
