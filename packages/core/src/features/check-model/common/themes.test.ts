/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import {
  changedMaterially,
  countBucket,
  findingSignature,
  groupingSliceSize,
  groupThemes,
  groupThemesSliced,
  markOf,
  messageTemplate,
  rankThemes,
  summariseTail,
  TemplateMemo,
  workloadOfPodName,
} from "./themes";

import type { Finding } from "../../cluster-checks/common/finding";
import type { WarningEventSummary } from "./themes";

const now = Date.UTC(2026, 11, 4, 12);

const oomKilled = (index: number, deployment = "web", namespace = "t29-ai-a"): Finding => ({
  checkId: "container-oom-killed",
  severity: "critical",
  kind: "Pod",
  name: `${deployment}-7d9f8b6c5-${String(index).padStart(5, "a")}`,
  namespace,
  uid: `uid-${deployment}-${index}`,
  selfLink: `/api/v1/namespaces/${namespace}/pods/${deployment}-${index}`,
  message: `Container app was OOMKilled ${index % 7} times, last at 2026-12-04T1${index % 10}:00:00Z (limit 128Mi)`,
  owner: { kind: "Deployment", name: deployment },
});

describe("message templates", () => {
  it("takes out the object's name, numbers, addresses, quoted text and generated names", () => {
    expect(
      messageTemplate(
        'Pod web-7d9f8b6c5-x2kq9 in t29-ai-a: back-off 5m0s restarting failed container "app" at 10.244.1.17:8080',
        "web-7d9f8b6c5-x2kq9",
        "t29-ai-a",
      ),
    ).toBe("Pod <name> in <ns>: back-off <duration> restarting failed container <q> at <ip>");
    expect(messageTemplate("Pulling image sha256:0123456789abcdef0123 for 3f2a9c1e-1111-2222-3333-444455556666")).toBe(
      "Pulling image <digest> for <uid>",
    );
  });

  it("reads the same for the same problem of different objects", () => {
    expect(messageTemplate(oomKilled(1).message)).toBe(messageTemplate(oomKilled(4).message));
  });
});

describe("grouping into themes", () => {
  it("makes 1,000 OOM kills of one Deployment one theme with a count and three examples", () => {
    const findings = [
      ...Array.from({ length: 1000 }, (_, index) => oomKilled(index)),
      ...Array.from({ length: 10 }, (_, index) => oomKilled(index, "api")),
    ];
    const themes = groupThemes(findings, [], now);

    expect(themes).toHaveLength(2);
    expect(themes[0]).toMatchObject({
      source: "finding",
      check: "container-oom-killed",
      severity: "critical",
      namespace: "t29-ai-a",
      workload: { kind: "Deployment", name: "web" },
      count: 1000,
      objects: 1000,
    });
    expect(themes[0].examples).toHaveLength(3);
    expect(themes[1]).toMatchObject({ workload: { name: "api" }, count: 10 });
  });

  it("groups Warning Events by reason, template, namespace and the workload their pods belong to, counting occurrences", () => {
    const event = (pod: string, count: number, node: string): WarningEventSummary => ({
      reason: "BackOff",
      message: `Back-off restarting failed container app in pod ${pod}_t29-ai-a(3f2a9c1e-1111-2222-3333-444455556666)`,
      namespace: "t29-ai-a",
      object: { kind: "Pod", name: pod },
      count,
      lastSeen: now - 60_000,
      node,
    });
    const themes = groupThemes(
      [],
      [
        event("web-7d9f8b6c5-x2kq9", 40, "node-1"),
        event("web-7d9f8b6c5-abcde", 2, "node-2"),
        event("web-7d9f8b6c5-zzzzz", 3, "node-1"),
      ],
      now,
    );

    expect(themes).toEqual([
      expect.objectContaining({
        source: "event",
        check: "BackOff",
        severity: "warning",
        workload: { kind: "Deployment", name: "web" },
        count: 45,
        objects: 3,
        nodes: ["node-1", "node-2"],
      }),
    ]);
  });

  it("guesses the workload of a pod named by an event", () => {
    expect(workloadOfPodName("web-7d9f8b6c5-x2kq9")).toEqual({ kind: "Deployment", name: "web" });
    expect(workloadOfPodName("db-0")).toEqual({ kind: "Workload", name: "db" });
    expect(workloadOfPodName("standalone")).toBeUndefined();
  });

  it("gives a finding the signature of its theme", () => {
    const memo = new TemplateMemo();
    const [theme] = groupThemes([oomKilled(1), oomKilled(2)], [], now, memo);

    expect(findingSignature(oomKilled(3), memo)).toBe(theme.signature);
  });

  it("groups 100,000 findings a slice at a time, the same as at once", async () => {
    const findings = Array.from({ length: 100_000 }, (_, index) =>
      oomKilled(index, `app-${index % 500}`, `ns-${index % 50}`),
    );
    let turns = 0;
    const sliced = await groupThemesSliced(findings, [], now, new TemplateMemo(), async () => {
      turns++;
    });

    expect(groupThemes(findings, [], now)).toEqual(sliced);
    expect(sliced).toHaveLength(500);
    expect(turns).toBe(findings.length / groupingSliceSize - 1);
  });

  it("computes no template again for findings its memo has seen", () => {
    const findings = Array.from({ length: 1_000 }, (_, index) => oomKilled(index, `app-${index % 5}`));
    const memo = new TemplateMemo();
    const templates = (memo as unknown as { templates: Map<string, string> }).templates;
    const first = groupThemes(findings, [], now, memo);
    const newTemplates = vi.spyOn(templates, "set");

    expect(groupThemes(findings, [], now, memo)).toEqual(first);
    expect(templates.size).toBe(findings.length);
    expect(newTemplates).not.toHaveBeenCalled();
  });
});

describe("ranking and material changes", () => {
  it("ranks by severity, count and recency", () => {
    const themes = groupThemes(
      [
        ...Array.from({ length: 50 }, (_, index) => ({ ...oomKilled(index, "many"), severity: "warning" as const })),
        ...Array.from({ length: 5 }, (_, index) => oomKilled(index, "few")),
      ],
      [
        {
          reason: "FailedMount",
          message: "old",
          namespace: "x",
          object: { kind: "Pod", name: "old-0" },
          count: 50,
          lastSeen: now - 3 * 24 * 3_600_000,
        },
      ],
      now,
    );

    expect(rankThemes(themes, now).map((theme) => theme.workload?.name)).toEqual(["few", "many", "old"]);
  });

  it("calls a theme changed when it is new, its count crosses a bucket, or its severity changes", () => {
    const [theme] = groupThemes(
      Array.from({ length: 5 }, (_, index) => oomKilled(index)),
      [],
      now,
    );
    const mark = markOf(theme);

    expect(changedMaterially(theme, undefined)).toBe(true);
    expect(changedMaterially(theme, mark)).toBe(false);
    expect(changedMaterially({ ...theme, count: 7 }, mark)).toBe(false);
    expect(changedMaterially({ ...theme, count: 8 }, mark)).toBe(true);
    expect(changedMaterially({ ...theme, severity: "warning" }, mark)).toBe(true);
    expect([1, 2, 3, 4, 7, 8, 1000].map(countBucket)).toEqual([0, 1, 1, 2, 2, 3, 9]);
  });

  it("summarises the long tail by check", () => {
    const themes = groupThemes(
      [oomKilled(1, "a"), oomKilled(2, "b"), oomKilled(3, "b"), { ...oomKilled(4, "c"), checkId: "other" }],
      [],
      now,
    );

    expect(summariseTail(themes)).toEqual([
      { check: "container-oom-killed", themes: 2, count: 3 },
      { check: "other", themes: 1, count: 1 },
    ]);
  });
});

describe("templates of names and contractions", () => {
  it("keeps the digits of names and the apostrophes of words", () => {
    expect(messageTemplate("storageclass.storage.k8s.io \"x\" not found: node(s) didn't match Pod's affinity")).toBe(
      "storageclass.storage.k8s.io <q> not found: node(s) didn't match Pod's affinity",
    );
  });
});
