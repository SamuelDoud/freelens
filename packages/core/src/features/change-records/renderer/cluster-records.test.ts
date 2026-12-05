/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { testRecord } from "../common/test-records";
import {
  ClusterRecords,
  expiredRecords,
  isPruneDue,
  readSharedSettings,
  toChangeEvent,
  toChangeRecordObject,
} from "./cluster-records";
import { KubeRequestError } from "./kube-access";

import type { KubeAccess, KubeRequest, RawObject } from "./kube-access";

const day = 24 * 60 * 60 * 1000;

describe("records in the cluster", () => {
  describe("whether the kind is installed", () => {
    const failing = (error: Error) =>
      new ClusterRecords((async () => {
        throw error;
      }) as KubeAccess);

    it("is not installed when the group is not there or not allowed", async () => {
      expect(await failing(new KubeRequestError("not found", 404)).isInstalled()).toBe(false);
      expect(await failing(new KubeRequestError("forbidden", 403)).isInstalled()).toBe(false);
    });

    it("is unknown when the request failed for another reason", async () => {
      expect(await failing(new KubeRequestError("timed out")).isInstalled()).toBeUndefined();
      expect(await failing(new KubeRequestError("bad gateway", 502)).isInstalled()).toBeUndefined();
    });
  });

  it("is a ChangeRecord named after the record, labelled with its target", () => {
    expect(toChangeRecordObject(testRecord(), "shop")).toMatchObject({
      apiVersion: "freelens.app/v1alpha1",
      kind: "ChangeRecord",
      metadata: {
        name: testRecord().id,
        namespace: "shop",
        labels: {
          "freelens.app/target-kind": "Deployment",
          "freelens.app/target-name": "web",
          "freelens.app/target-uid": "uid-web",
          "freelens.app/via": "user",
          "freelens.app/outcome": "succeeded",
        },
      },
      spec: testRecord(),
    });
  });

  it("is an events.k8s.io Event on the object", () => {
    const record = testRecord({ via: { kind: "agent", provider: "claude", model: "opus" } });

    expect(toChangeEvent(record, "shop", "laptop")).toEqual({
      apiVersion: "events.k8s.io/v1",
      kind: "Event",
      metadata: { generateName: "freelens-change-", namespace: "shop" },
      eventTime: "2026-01-02T03:04:06.000000Z",
      reportingController: "freelens.app/freelens",
      reportingInstance: "laptop",
      action: "scale",
      reason: "FreelensChange",
      type: "Normal",
      regarding: { apiVersion: "apps/v1", kind: "Deployment", name: "web", namespace: "shop", uid: "uid-web" },
      note: `Scale Deployment shop/web from 2 to 3 replicas (by sam@corp via claude; Freelens change record ${record.id})`,
    });
  });

  it("names the agent rather than its provider in the note when the record has one", () => {
    const record = testRecord({
      via: { kind: "agent", provider: "claude", model: "haiku", agent: "Freelens check model", tool: "suggested-fix" },
    });

    expect(toChangeEvent(record, "shop", "laptop").note).toContain("via Freelens check model;");
  });
  it("reads the shared settings, with defaults for what is missing or wrong", () => {
    expect(readSharedSettings(undefined)).toEqual({ retentionDays: 30, clusterScopedNamespace: "default" });
    expect(readSharedSettings({ data: { retentionDays: "7", clusterScopedNamespace: "ops" } })).toEqual({
      retentionDays: 7,
      clusterScopedNamespace: "ops",
    });
    expect(readSharedSettings({ data: { retentionDays: "-1" } }).retentionDays).toBe(30);
  });

  it("prunes at most once a day", () => {
    expect(isPruneDue(undefined, 0)).toBe(true);
    expect(isPruneDue(0, day - 1)).toBe(false);
    expect(isPruneDue(0, day)).toBe(true);
  });

  describe("pruning", () => {
    const now = Date.parse("2026-02-01T00:00:00Z");
    const aged = (name: string, daysOld: number, namespace = "shop", finishedAt?: string) => ({
      ...toChangeRecordObject(
        testRecord({ id: name, finishedAt: finishedAt ?? new Date(now - daysOld * day).toISOString() }),
        namespace,
      ),
      metadata: {
        name,
        namespace,
        creationTimestamp: new Date(now - daysOld * day).toISOString(),
      },
    });
    /** A cluster that holds these records, served in pages by `limit` and `continue`, and records its requests. */
    const clusterHolding = (items: RawObject[], onDelete: (request: KubeRequest) => void = () => {}) => {
      const requests: KubeRequest[] = [];
      const kube: KubeAccess = async (request) => {
        requests.push(request);

        if (request.method === "DELETE") {
          onDelete(request);

          return undefined;
        }

        const limit = Number(request.query?.limit ?? items.length);
        const from = Number(request.query?.continue ?? 0);
        const next = from + limit;

        return { items: items.slice(from, next), metadata: next < items.length ? { continue: String(next) } : {} };
      };

      return { kube, requests, deletes: () => requests.filter((request) => request.method === "DELETE") };
    };
    const noSleep = async () => {};

    it("prunes the records older than the retention", async () => {
      const old = aged("old", 31);
      const recent = aged("recent", 29);
      const cluster = clusterHolding([old, recent]);

      expect(expiredRecords([old, recent], 30, now)).toHaveLength(1);
      expect(await new ClusterRecords(cluster.kube).prune(30, now, { sleep: noSleep })).toEqual({
        deleted: 1,
        more: false,
        forbidden: false,
      });
      expect(cluster.deletes().map((request) => request.path)).toEqual([
        "/apis/freelens.app/v1alpha1/namespaces/shop/changerecords/old",
      ]);
    });

    it("lists in pages of 500 with continue", async () => {
      const cluster = clusterHolding(Array.from({ length: 1200 }, (_, index) => aged(`r${index}`, 1)));

      await new ClusterRecords(cluster.kube).prune(30, now, { sleep: noSleep });

      expect(cluster.requests.filter((request) => request.method === "GET").map((request) => request.query)).toEqual([
        { limit: 500 },
        { limit: 500, continue: "500" },
        { limit: 500, continue: "1000" },
      ]);
    });

    it("deletes at most 10 per second and stops at the cap with more", async () => {
      const cluster = clusterHolding(Array.from({ length: 30 }, (_, index) => aged(`r${index}`, 40)));
      const pauses: number[] = [];

      const result = await new ClusterRecords(cluster.kube).prune(30, now, {
        maxDeletes: 25,
        sleep: async (ms) => {
          pauses.push(ms);
        },
      });

      expect(result).toEqual({ deleted: 25, more: true, forbidden: false });
      expect(pauses).toHaveLength(25);
      expect(pauses.every((ms) => ms >= 100)).toBe(true);
    });

    it("stops deleting in a namespace after a 403, and the run after three namespaces in a row", async () => {
      const refused = new Set(["a", "b", "c", "d"]);
      const items = ["a", "a", "a", "b", "b", "c", "d", "d"].map((namespace, index) =>
        aged(`r${index}`, 40, namespace),
      );
      const cluster = clusterHolding(items, (request) => {
        if (refused.has(request.path.split("/")[5])) {
          throw new KubeRequestError("forbidden", 403, "Forbidden");
        }
      });
      const result = await new ClusterRecords(cluster.kube).prune(30, now, { sleep: noSleep });

      // one attempt each in a, b and c; a's other records were skipped; the run ended at the third
      expect(cluster.deletes().map((request) => request.path.split("/")[5])).toEqual(["a", "b", "c"]);
      expect(result).toMatchObject({ deleted: 0, forbidden: true });
    });

    it("a record with a future finishedAt and an old creationTimestamp is pruned", async () => {
      const skewed = aged("skewed", 40, "shop", new Date(now + 400 * day).toISOString());
      const honest = { ...aged("fresh", 1), spec: { finishedAt: new Date(now - 90 * day).toISOString() } };
      const cluster = clusterHolding([skewed, honest]);

      await new ClusterRecords(cluster.kube).prune(30, now, { sleep: noSleep });

      expect(cluster.deletes().map((request) => request.path.split("/").at(-1))).toEqual(["skewed"]);
    });

    it("counts a 404 as deleted, and gives the user no more when the list is refused", async () => {
      const gone = clusterHolding([aged("a", 40)], () => {
        throw new KubeRequestError("not found", 404, "NotFound");
      });

      expect((await new ClusterRecords(gone.kube).prune(30, now, { sleep: noSleep })).deleted).toBe(1);

      const refusedList = new ClusterRecords(async () => {
        throw new KubeRequestError("forbidden", 403, "Forbidden");
      });

      expect(await refusedList.prune(30, now)).toEqual({ deleted: 0, more: false, forbidden: true });
    });

    it("stops with more when the list expires, and throws when the cluster cannot be reached", async () => {
      const expired = new ClusterRecords(async () => {
        throw new KubeRequestError("too old", 410, "Expired");
      });

      expect(await expired.prune(30, now)).toEqual({ deleted: 0, more: true, forbidden: false });
      await expect(
        new ClusterRecords(async () => {
          throw new KubeRequestError("unavailable", 503);
        }).prune(30, now),
      ).rejects.toMatchObject({ code: 503 });
    });
  });
});
