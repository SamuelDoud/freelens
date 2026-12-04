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
import { fakeApiServer } from "./test-utils/fake-api-server";

const day = 24 * 60 * 60 * 1000;

describe("records in the cluster", () => {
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

  it("prunes the records older than the retention", async () => {
    const now = Date.parse("2026-02-01T00:00:00Z");
    const server = fakeApiServer();
    const old = testRecord({ id: "old", finishedAt: new Date(now - 31 * day).toISOString() });
    const recent = testRecord({ id: "recent", finishedAt: new Date(now - 29 * day).toISOString() });

    expect(
      expiredRecords([toChangeRecordObject(old, "shop"), toChangeRecordObject(recent, "shop")], 30, now),
    ).toHaveLength(1);

    const records = new ClusterRecords(async (request) =>
      request.method === "GET" && request.path === "/apis/freelens.app/v1alpha1/changerecords"
        ? { items: [toChangeRecordObject(old, "shop"), toChangeRecordObject(recent, "shop")] }
        : server.kube(request),
    );

    server.put("/apis/freelens.app/v1alpha1/namespaces/shop/changerecords/old", toChangeRecordObject(old, "shop"));

    expect(await records.prune(30, now)).toBe(1);
    expect(server.writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/apis/freelens.app/v1alpha1/namespaces/shop/changerecords/old",
      }),
    ]);
  });
});
