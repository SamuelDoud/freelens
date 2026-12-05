/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { collectTimeline, limits, toLabelSelectorQuery } from "./collect";
import { describeTimeline } from "./describe";

import type { ChangeRecord } from "../../change-records/common/change-record";
import type {
  TimelineCollectDependencies,
  TimelineHistorySource,
  TimelineKubeGet,
  TimelineKubeRequest,
} from "./collect";
import type { RawObject } from "./raw-object";

const at = (minutes: number) => new Date(Date.parse("2026-12-04T12:00:00Z") + minutes * 60_000).toISOString();
const window = { since: Date.parse(at(-60)), until: Date.parse(at(0)) };

const notFound = () => Object.assign(new Error("not found"), { code: 404 });

/** A cluster that answers from a table of paths, with the selectors of a request after a "?". */
const fakeCluster = (routes: Record<string, RawObject | Error | ((request: TimelineKubeRequest) => RawObject)>) => {
  const calls: { path: string; request: TimelineKubeRequest }[] = [];
  const get: TimelineKubeGet = async (path, request = {}) => {
    calls.push({ path, request });

    const { limit: _limit, continue: _continue, ...selectors } = request.query ?? {};
    const key = Object.keys(selectors).length
      ? `${path}?${Object.entries(selectors)
          .map(([name, value]) => `${name}=${value}`)
          .join("&")}`
      : path;
    const answer = routes[key];

    if (answer === undefined) throw notFound();
    if (answer instanceof Error) throw answer;

    return typeof answer === "function" ? answer(request) : answer;
  };

  return { get, calls };
};

const list = (...items: RawObject[]) => ({ items, metadata: {} });

const dependencies = (
  get: TimelineKubeGet,
  extra: Partial<TimelineCollectDependencies> = {},
): TimelineCollectDependencies => ({
  get,
  localChangeRecords: () => [],
  changeRecordsInCluster: () => false,
  ...extra,
});

const deployment = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name: "payments",
    namespace: "shop",
    uid: "d-1",
    creationTimestamp: at(-6000),
    managedFields: [
      { manager: "kubectl-set", time: at(-28), fieldsV1: { "f:spec": { "f:template": { "f:spec": {} } } } },
    ],
  },
  spec: {
    replicas: 2,
    selector: { matchLabels: { app: "payments" } },
    template: {
      spec: {
        containers: [{ name: "api", image: "payments:v2.14", envFrom: [{ configMapRef: { name: "settings" } }] }],
      },
    },
  },
};

const replicaSet = (name: string, revision: number, created: string, image: string) => ({
  metadata: {
    name,
    uid: `rs-${name}`,
    namespace: "shop",
    creationTimestamp: created,
    annotations: { "deployment.kubernetes.io/revision": String(revision) },
    ownerReferences: [{ kind: "Deployment", name: "payments", uid: "d-1", controller: true }],
  },
  spec: { template: { spec: { containers: [{ name: "api", image }] } } },
});

const pod = {
  metadata: {
    name: "payments-new-x1y2z",
    namespace: "shop",
    uid: "p-1",
    creationTimestamp: at(-27),
    ownerReferences: [{ kind: "ReplicaSet", name: "payments-new", uid: "rs-payments-new", controller: true }],
  },
  spec: { nodeName: "node-a" },
  status: {
    containerStatuses: [
      {
        name: "api",
        restartCount: 3,
        lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: at(-10) } },
      },
    ],
  },
};

const warning = (uid: string, kind: string, name: string, reason: string, time: string) => ({
  metadata: { uid, namespace: "shop" },
  involvedObject: { kind, name, namespace: "shop" },
  type: "Warning",
  reason,
  message: `${reason} happened`,
  firstTimestamp: time,
  lastTimestamp: time,
});

const shop = {
  "/apis/apps/v1/namespaces/shop/deployments/payments": deployment,
  "/apis/apps/v1/namespaces/shop/replicasets?labelSelector=app=payments": list(
    replicaSet("payments-old", 4, at(-500), "payments:v2.13"),
    replicaSet("payments-new", 5, at(-28), "payments:v2.14"),
  ),
  "/api/v1/namespaces/shop/pods?labelSelector=app=payments": list(pod, {
    metadata: { name: "payments-canary-abcde", uid: "p-9", ownerReferences: [{ kind: "ReplicaSet", name: "other" }] },
    status: {
      containerStatuses: [
        { name: "api", lastState: { terminated: { reason: "Error", exitCode: 1, finishedAt: at(-5) } } },
      ],
    },
  }),
  "/api/v1/namespaces/shop/events?fieldSelector=involvedObject.uid=d-1": list({
    metadata: { uid: "e-scale" },
    involvedObject: { kind: "Deployment", name: "payments", uid: "d-1" },
    type: "Normal",
    reason: "ScalingReplicaSet",
    message: "Scaled up replica set payments-new to 2",
    firstTimestamp: at(-28),
    lastTimestamp: at(-28),
  }),
  "/api/v1/namespaces/shop/events?fieldSelector=type=Warning": list(
    warning("e-1", "Pod", "payments-new-x1y2z", "BackOff", at(-9)),
    warning("e-2", "Pod", "checkout-7d9f-abcde", "BackOff", at(-9)),
  ),
  "/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers": list(),
  "/api/v1/nodes/node-a": {
    metadata: { name: "node-a", uid: "n-1" },
    status: { conditions: [{ type: "Ready", status: "True", lastTransitionTime: at(-9000) }] },
  },
  "/api/v1/namespaces/shop/configmaps/settings": {
    metadata: {
      name: "settings",
      uid: "cm-1",
      creationTimestamp: at(-9000),
      managedFields: [{ manager: "kubectl-edit", time: at(-45), fieldsV1: { "f:data": { "f:LEVEL": {} } } }],
    },
  },
};

const record: ChangeRecord = {
  id: "01abc",
  actor: { username: "sam", source: "api-server" },
  via: { kind: "user" },
  target: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments", uid: "d-1" },
  action: "restart",
  summary: "Restart Deployment shop/payments",
  dryRun: { result: "allowed" },
  outcome: { result: "succeeded" },
  startedAt: at(-3),
  finishedAt: at(-3),
};

describe("collectTimeline", () => {
  it("merges a Deployment's rollouts, pods, events, config, node and change records, scoped to it", async () => {
    const { get, calls } = fakeCluster(shop);
    const result = await collectTimeline(
      { kind: "Deployment", namespace: "shop", name: "payments" },
      window,
      dependencies(get, { localChangeRecords: () => [record] }),
    );

    expect(result.entries.map((entry) => [entry.time, entry.kind, entry.summary])).toEqual([
      [at(-3), "change", "Restart Deployment shop/payments — succeeded"],
      [at(-9), "event", "BackOff: BackOff happened"],
      [at(-10), "oom", "Container api OOMKilled (exit 137), 3 restarts"],
      [at(-28), "scale", "ScalingReplicaSet: Scaled up replica set payments-new to 2"],
      [at(-28), "rollout", "Revision 5: image api: payments:v2.13 → payments:v2.14"],
      [at(-45), "config", "ConfigMap settings data changed"],
    ]);
    expect(calls.find((call) => call.path.endsWith("/configmaps/settings"))?.request.metadataOnly).toBe(true);
    // Nothing cluster-wide: every list is of the namespace, and selected.
    expect(
      calls
        .map((call) => call.path)
        .filter((path) => !path.includes("/namespaces/shop/") && !path.startsWith("/api/v1/nodes/")),
    ).toEqual([]);
    expect(result.sources.find((source) => source.name === "ReplicaSets")?.note).toBe("revisions 4–5 kept");
  });

  it("tells the agent what changed just before the first problem", async () => {
    const { get } = fakeCluster(shop);
    const text = describeTimeline(
      await collectTimeline({ kind: "Deployment", namespace: "shop", name: "payments" }, window, dependencies(get)),
    );

    expect(text).toContain(
      "What changed: Deployment shop/payments, 2026-12-04T11:00:00Z to 2026-12-04T12:00:00Z (60 min).",
    );
    expect(text).toContain(
      "First critical problem: 2026-12-04T11:50:00Z Pod shop/payments-new-x1y2z: Container api OOMKilled (exit 137), 3 restarts. Changes before it, nearest first: 18 min before, Deployment shop/payments: Revision 5: image api: payments:v2.13 → payments:v2.14 (by kubectl-set)",
    );
    expect(text).toContain("2026-12-04T11:32:00Z  rollout  info  Deployment shop/payments  Revision 5");
    expect(text).toContain("    image api: payments:v2.13 → payments:v2.14");
  });

  it("follows a pod to its Deployment's rollouts, without the other pods", async () => {
    const { get, calls } = fakeCluster({
      ...shop,
      "/api/v1/namespaces/shop/pods/payments-new-x1y2z": pod,
      "/apis/apps/v1/namespaces/shop/replicasets/payments-new": {
        ...replicaSet("payments-new", 5, at(-28), "payments:v2.14"),
        metadata: {
          ...replicaSet("payments-new", 5, at(-28), "payments:v2.14").metadata,
          ownerReferences: [{ kind: "Deployment", name: "payments", uid: "d-1", controller: true }],
        },
      },
      "/api/v1/namespaces/shop/events?fieldSelector=involvedObject.uid=p-1": list(
        warning("e-1", "Pod", "payments-new-x1y2z", "BackOff", at(-9)),
      ),
      "/api/v1/namespaces/shop/events?fieldSelector=involvedObject.uid=rs-payments-new": list(),
    });
    const result = await collectTimeline(
      { kind: "Pod", namespace: "shop", name: "payments-new-x1y2z" },
      window,
      dependencies(get),
    );

    expect(result.entries.map((entry) => entry.kind)).toEqual(["event", "oom", "created", "scale", "rollout"]);
    expect(calls.some((call) => call.path === "/api/v1/namespaces/shop/pods")).toBe(false);
    expect(calls.some((call) => call.request.query?.fieldSelector === "type=Warning")).toBe(false);
  });

  it("reads a namespace's revisions as metadata, and the templates only of those in the window", async () => {
    const metadataOf = (object: RawObject) => ({
      apiVersion: "meta.k8s.io/v1",
      kind: "PartialObjectMetadata",
      metadata: object.metadata,
    });
    const { get, calls } = fakeCluster({
      "/api/v1/namespaces/shop": { metadata: { name: "shop", creationTimestamp: at(-9000) } },
      "/apis/apps/v1/namespaces/shop/replicasets": list(
        metadataOf(replicaSet("payments-oldest", 3, at(-900), "payments:v2.12")),
        metadataOf(replicaSet("payments-old", 4, at(-500), "payments:v2.13")),
        metadataOf(replicaSet("payments-new", 5, at(-28), "payments:v2.14")),
      ),
      "/apis/apps/v1/namespaces/shop/replicasets/payments-old": replicaSet(
        "payments-old",
        4,
        at(-500),
        "payments:v2.13",
      ),
      "/apis/apps/v1/namespaces/shop/replicasets/payments-new": replicaSet(
        "payments-new",
        5,
        at(-28),
        "payments:v2.14",
      ),
      "/apis/apps/v1/namespaces/shop/deployments": list(metadataOf(deployment)),
      "/apis/apps/v1/namespaces/shop/controllerrevisions": list(),
      "/apis/apps/v1/namespaces/shop/statefulsets": list(),
      "/apis/apps/v1/namespaces/shop/daemonsets": list(),
      "/apis/batch/v1/namespaces/shop/jobs": list(),
      "/apis/batch/v1/namespaces/shop/cronjobs": list(),
      "/api/v1/namespaces/shop/pods": list(pod),
      "/api/v1/nodes/node-a": shop["/api/v1/nodes/node-a"],
      "/api/v1/namespaces/shop/events?fieldSelector=type=Warning":
        shop["/api/v1/namespaces/shop/events?fieldSelector=type=Warning"],
      "/api/v1/namespaces/shop/events?fieldSelector=reason=ScalingReplicaSet": list(),
      "/api/v1/namespaces/shop/events?fieldSelector=reason=SuccessfulRescale": list(),
      "/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers": list(),
      "/api/v1/namespaces/shop/secrets?labelSelector=owner=helm": list(),
      "/api/v1/namespaces/shop/configmaps": list(shop["/api/v1/namespaces/shop/configmaps/settings"]),
      "/api/v1/namespaces/shop/secrets": list(),
    });
    const result = await collectTimeline({ kind: "Namespace", name: "shop" }, window, dependencies(get));

    expect(result.entries.find((entry) => entry.kind === "rollout")?.summary).toBe(
      "Revision 5: image api: payments:v2.13 → payments:v2.14",
    );
    expect(result.entries.filter((entry) => entry.kind === "event")).toHaveLength(2);
    // A metadata-only list calls its items PartialObjectMetadata; the entries name the real kind.
    expect(result.entries.find((entry) => entry.kind === "rollout")?.object).toMatchObject({
      apiVersion: "apps/v1",
      kind: "Deployment",
      name: "payments",
    });
    expect(calls.some((call) => call.path.endsWith("/replicasets/payments-oldest"))).toBe(false);
    expect(
      calls
        .filter((call) => /\/(replicasets|deployments|configmaps|secrets|jobs|cronjobs)$/.test(call.path))
        .every((call) => call.request.metadataOnly),
    ).toBe(true);
    expect(result.sources.filter((source) => source.error)).toEqual([]);
  });

  it("notes a source the user may not read, and goes on with the others", async () => {
    const { get } = fakeCluster({
      ...shop,
      "/api/v1/namespaces/shop/events?fieldSelector=type=Warning": Object.assign(new Error("forbidden"), { code: 403 }),
    });
    const result = await collectTimeline(
      { kind: "Deployment", namespace: "shop", name: "payments" },
      window,
      dependencies(get),
    );

    expect(result.sources).toContainEqual({ name: "Warning events", error: "not allowed" });
    expect(result.entries.some((entry) => entry.kind === "rollout")).toBe(true);
  });

  it("asks for the pods' own warnings when the namespace has more than it reads", async () => {
    const { get, calls } = fakeCluster({
      ...shop,
      "/api/v1/namespaces/shop/events?fieldSelector=type=Warning": () => ({
        items: [warning("e-x", "Pod", "other-abcde", "BackOff", at(-5))],
        metadata: { continue: "more" },
      }),
      "/api/v1/namespaces/shop/events?fieldSelector=involvedObject.uid=p-1,type=Warning": list(
        warning("e-own", "Pod", "payments-new-x1y2z", "OOMKilling", at(-10)),
      ),
    });
    const result = await collectTimeline(
      { kind: "Deployment", namespace: "shop", name: "payments" },
      window,
      dependencies(get),
    );

    expect(result.entries.some((entry) => entry.id === "event:e-own")).toBe(true);
    expect(
      calls.filter((call) => call.request.query?.fieldSelector?.toString().endsWith(",type=Warning")),
    ).toHaveLength(1);
  });

  it("pages through a list and stops at its limit", async () => {
    let pages = 0;
    const { get, calls } = fakeCluster({
      ...shop,
      "/api/v1/namespaces/shop/pods?labelSelector=app=payments": () => {
        pages++;

        return { items: [pod], metadata: { continue: `page-${pages}` } };
      },
    });

    await collectTimeline({ kind: "Deployment", namespace: "shop", name: "payments" }, window, dependencies(get));

    const podCalls = calls.filter((call) => call.path === "/api/v1/namespaces/shop/pods");

    expect(podCalls[0].request.query).toEqual({ labelSelector: "app=payments", limit: limits.pageSize });
    expect(podCalls[1].request.query?.continue).toBe("page-1");
    expect(podCalls.length).toBe(limits.podsOfWorkload);
  });

  it("stops when the signal aborts", async () => {
    const abort = new AbortController();
    const { get } = fakeCluster(shop);

    abort.abort();

    await expect(
      collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get),
        abort.signal,
      ),
    ).rejects.toThrow();
  });

  describe("change records in the cluster", () => {
    const recordsPath = "/apis/freelens.app/v1alpha1/namespaces/shop/changerecords";
    const aboutDeployment = `${recordsPath}?labelSelector=freelens.app/target-kind=Deployment,freelens.app/target-name=payments`;

    it("an object's change records are asked by label", async () => {
      const { get, calls } = fakeCluster({
        ...shop,
        [aboutDeployment]: list({ spec: record }),
        [recordsPath]: list(),
      });
      const result = await collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get, { changeRecordsInCluster: () => true }),
      );

      expect(
        calls.some(
          (call) =>
            call.path === recordsPath && call.request.query?.labelSelector?.toString().includes("target-name=payments"),
        ),
      ).toBe(true);
      expect(result.entries.some((entry) => entry.id === "change:01abc")).toBe(true);
      expect(result.sources.filter((source) => source.error)).toEqual([]);
    });

    it("names the change records as not read when it is not known whether the cluster keeps them", async () => {
      const { get, calls } = fakeCluster({ ...shop, [aboutDeployment]: list({ spec: record }), [recordsPath]: list() });
      const result = await collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get, { changeRecordsInCluster: () => undefined }),
      );

      expect(calls.some((call) => call.path === recordsPath)).toBe(false);
      expect(result.sources.find((source) => source.name === "Change records")?.error).toMatch(/not known/);
    });

    it("asks for a pod's by label too, and for the records of any other object", async () => {
      const { get, calls } = fakeCluster({
        "/api/v1/namespaces/shop/pods/payments-new-x1y2z": pod,
        "/api/v1/namespaces/shop/events?fieldSelector=involvedObject.uid=p-1": list(),
        "/api/v1/nodes/node-a": shop["/api/v1/nodes/node-a"],
        [`${recordsPath}?labelSelector=freelens.app/target-kind=Pod,freelens.app/target-name=payments-new-x1y2z`]:
          list(),
        [`${recordsPath}?labelSelector=freelens.app/target-kind=Service,freelens.app/target-name=web`]: list(),
        "/api/v1/namespaces/shop/events?fieldSelector=type=Warning": list(),
      });
      const inCluster = dependencies(get, { changeRecordsInCluster: () => true });

      await collectTimeline({ kind: "Pod", namespace: "shop", name: "payments-new-x1y2z" }, window, inCluster);
      await collectTimeline({ kind: "Service", namespace: "shop", name: "web" }, window, inCluster);

      expect(
        calls.filter((call) => call.path === recordsPath).map((call) => call.request.query?.labelSelector),
      ).toEqual([
        "freelens.app/target-kind=Pod,freelens.app/target-name=payments-new-x1y2z",
        "freelens.app/target-kind=Service,freelens.app/target-name=web",
      ]);
    });
  });

  it("names a list that stopped at its limit in the sources line", async () => {
    const { get } = fakeCluster({
      ...shop,
      "/apis/apps/v1/namespaces/shop/replicasets?labelSelector=app=payments": () => ({
        items: [replicaSet("payments-new", 5, at(-28), "payments:v2.14")],
        metadata: { continue: "more" },
      }),
      "/apis/freelens.app/v1alpha1/namespaces/shop/changerecords": () => ({
        items: [{ spec: record }],
        metadata: { continue: "more" },
      }),
      "/apis/freelens.app/v1alpha1/namespaces/shop/changerecords?labelSelector=freelens.app/target-kind=Deployment,freelens.app/target-name=payments":
        list(),
    });
    const result = await collectTimeline(
      { kind: "Deployment", namespace: "shop", name: "payments" },
      window,
      dependencies(get, { changeRecordsInCluster: () => true }),
    );

    expect(result.sources).toContainEqual({
      name: "ReplicaSets",
      note: `only the first ${limits.namespaceObjects} ReplicaSets read`,
    });
    expect(result.sources).toContainEqual({
      name: "Change records",
      note: `only the first ${limits.changeRecords} change records read`,
    });
  });

  it("a namespace the user may not get still shows its timeline, with a note", async () => {
    const { get } = fakeCluster({
      "/api/v1/namespaces/shop": Object.assign(new Error("forbidden"), { code: 403 }),
      "/api/v1/namespaces/shop/events?fieldSelector=type=Warning":
        shop["/api/v1/namespaces/shop/events?fieldSelector=type=Warning"],
    });
    const result = await collectTimeline({ kind: "Namespace", name: "shop" }, window, dependencies(get));

    expect(result.sources).toContainEqual({ name: "Namespace", error: "not allowed" });
    expect(result.entries.some((entry) => entry.kind === "event")).toBe(true);
  });

  describe("with the Freelens server's history", () => {
    const serverEntry = {
      id: "rollout:d-1:5",
      time: at(-28),
      kind: "rollout" as const,
      severity: "info" as const,
      object: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments", uid: "d-1" },
      summary: "Revision 5",
      actor: "alice",
      source: "server" as const,
    };

    it("merges it by id and says since when it holds history", async () => {
      const { get } = fakeCluster(shop);
      const history: TimelineHistorySource = {
        isAvailable: () => true,
        fetch: vi.fn(async () => ({
          entries: [
            serverEntry,
            { ...serverEntry, id: "event:old", kind: "event" as const, time: at(-50), summary: "Old" },
          ],
          oldest: at(-9000),
        })),
      };
      const result = await collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get, { history }),
      );

      expect(history.fetch).toHaveBeenCalledWith(
        {
          namespace: "shop",
          kind: "Deployment",
          name: "payments",
          since: at(-60),
          until: at(0),
          limit: limits.history,
        },
        undefined,
      );
      expect(result.entries.filter((entry) => entry.id === "rollout:d-1:5")).toMatchObject([
        { source: "server", actor: "alice", detail: expect.stringContaining("image api") },
      ]);
      expect(result.entries.some((entry) => entry.id === "event:old")).toBe(true);
      expect(result.historySince).toBe(at(-9000));
    });

    it("a server history the server cut is named in the sources line", async () => {
      const { get } = fakeCluster(shop);
      const history: TimelineHistorySource = {
        isAvailable: () => true,
        fetch: async () => ({ entries: [serverEntry], oldest: at(-9000), truncated: true }),
      };
      const result = await collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get, { history }),
      );

      expect(
        result.sources.filter((source) => source.name === "Freelens server").map((source) => source.note),
      ).toContain(`only the newest 1 entries read, back to ${at(-28)}`);
      expect(result.historySince).toBeUndefined();
      expect(result.historyReachesBackTo).toBe(at(-28));
    });

    it("falls back to what the cluster keeps when the server fails, and is not asked when not in use", async () => {
      const { get } = fakeCluster(shop);
      const failing: TimelineHistorySource = {
        isAvailable: () => true,
        fetch: async () => {
          throw Object.assign(new Error("bad gateway"), { code: 502 });
        },
      };
      const result = await collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get, { history: failing }),
      );

      expect(result.sources).toContainEqual({ name: "Freelens server", error: "bad gateway" });
      expect(result.entries.some((entry) => entry.kind === "rollout")).toBe(true);

      const unused = { isAvailable: () => false, fetch: vi.fn() };

      await collectTimeline(
        { kind: "Deployment", namespace: "shop", name: "payments" },
        window,
        dependencies(get, { history: unused }),
      );
      expect(unused.fetch).not.toHaveBeenCalled();
    });
  });
});

describe("toLabelSelectorQuery", () => {
  it("writes match labels and expressions as a selector", () => {
    expect(
      toLabelSelectorQuery({
        matchLabels: { app: "payments" },
        matchExpressions: [
          { key: "tier", operator: "In", values: ["api", "web"] },
          { key: "canary", operator: "DoesNotExist" },
          { key: "zone", operator: "Exists" },
        ],
      }),
    ).toBe("app=payments,tier in (api,web),!canary,zone");
  });
});
