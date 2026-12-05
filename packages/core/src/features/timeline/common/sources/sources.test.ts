/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { changeRecordEntries } from "./change-records";
import { eventEntries, messageTemplate } from "./events";
import { helmReleaseOf, helmRevisionEntries } from "./helm";
import { hpaEntries, scalesTarget } from "./hpa";
import { configDataEntries, replicaEntries } from "./managed-fields";
import { nodeEntries } from "./nodes";
import { nodesOfPods, terminationEntries } from "./pods";
import {
  controllerRevision,
  cronJobRunEntries,
  replicaSetRevision,
  revisionsOwnedBy,
  rolloutEntries,
  workloadConditionEntries,
} from "./rollouts";

import type { ChangeRecord } from "../../../change-records/common/change-record";

const at = (minutes: number) => new Date(Date.parse("2026-12-04T12:00:00Z") + minutes * 60_000).toISOString();
const window = { since: Date.parse(at(-60)), until: Date.parse(at(0)) };

const deployment = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name: "payments",
    namespace: "shop",
    uid: "d-1",
    managedFields: [
      { manager: "kube-controller-manager", time: at(-17), fieldsV1: { "f:status": {} } },
      { manager: "kubectl-set", time: at(-18), fieldsV1: { "f:spec": { "f:template": { "f:spec": {} } } } },
    ],
  },
  spec: { replicas: 3 },
};
const owner = { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments", uid: "d-1" };

const replicaSet = (name: string, revision: number, created: string, image: string, ownerUid = "d-1") => ({
  metadata: {
    name,
    namespace: "shop",
    uid: `rs-${name}`,
    creationTimestamp: created,
    annotations: { "deployment.kubernetes.io/revision": String(revision) },
    ownerReferences: [{ kind: "Deployment", name: "payments", uid: ownerUid, controller: true }],
  },
  spec: { template: { spec: { containers: [{ name: "api", image }] } } },
});

describe("rollouts", () => {
  it("an unread template does not read as no change", () => {
    const withoutTemplate = (name: string, revision: number, created: string) => ({
      revision,
      name,
      created: Date.parse(created),
    });
    const [entry] = rolloutEntries(
      deployment,
      owner,
      [withoutTemplate("payments-b", 4, at(-120)), withoutTemplate("payments-c", 5, at(-18))],
      window,
    );

    expect(entry.summary).toBe("Revision 5: the diff was not read");
    expect(entry.summary).not.toContain("no change");
  });

  const replicaSets = [
    replicaSet("payments-c", 5, at(-18), "payments:v2.14"),
    replicaSet("payments-a", 3, at(-300), "payments:v2.12"),
    replicaSet("payments-b", 4, at(-120), "payments:v2.13"),
    replicaSet("other-x", 9, at(-5), "other:1", "d-2"),
  ];

  it("gives each revision in the window with what changed since the one before, and who made it", () => {
    const revisions = revisionsOwnedBy("d-1", replicaSets, replicaSetRevision);

    expect(revisions.map((revision) => revision.revision)).toEqual([3, 4, 5]);
    expect(rolloutEntries(deployment, owner, revisions, window)).toEqual([
      {
        id: "rollout:d-1:5",
        time: at(-18),
        kind: "rollout",
        severity: "info",
        object: owner,
        summary: "Revision 5: image api: payments:v2.13 → payments:v2.14",
        detail: "image api: payments:v2.13 → payments:v2.14\nReplicaSet payments-c, after revision 4",
        actor: "kubectl-set",
        source: "cluster",
      },
    ]);
  });

  it("places a rollback at the last write to the template, as its ReplicaSet is old", () => {
    const rolledBack = [replicaSets[2], replicaSet("payments-a", 5, at(-300), "payments:v2.12")];
    const [entry] = rolloutEntries(deployment, owner, revisionsOwnedBy("d-1", rolledBack, replicaSetRevision), window);

    expect(entry.time).toBe(at(-18));
    expect(entry.summary).toBe("Rolled back to revision 5 (payments-a): image api: payments:v2.13 → payments:v2.12");
  });

  it("reads the template of a ControllerRevision", () => {
    const revision = controllerRevision({
      metadata: { name: "web-7f", creationTimestamp: at(-5) },
      revision: 2,
      data: { spec: { template: { spec: { containers: [{ name: "web", image: "nginx:1" }] } } } },
    });

    expect(revision).toMatchObject({
      revision: 2,
      name: "web-7f",
      template: { spec: { containers: [{ image: "nginx:1" }] } },
    });
  });

  it("reports a stuck rollout from the Deployment's conditions", () => {
    const stuck = {
      ...deployment,
      status: {
        conditions: [
          { type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded", lastTransitionTime: at(-3) },
          { type: "Available", status: "True", lastTransitionTime: at(-3) },
        ],
      },
    };

    expect(workloadConditionEntries(stuck, owner, window)).toMatchObject([
      { kind: "rollout", severity: "warning", summary: "Progressing False: ProgressDeadlineExceeded" },
    ]);
  });

  it("gives the Jobs of a CronJob with how they ended", () => {
    const job = (name: string, started: string, conditions: object[]) => ({
      metadata: { name, namespace: "shop", uid: name, ownerReferences: [{ uid: "cj-1" }] },
      status: { startTime: started, completionTime: conditions.length ? at(-9) : undefined, conditions },
    });

    expect(
      cronJobRunEntries(
        { metadata: { uid: "cj-1" } },
        [
          job("report-1", at(-10), [{ type: "Failed", status: "True", message: "BackoffLimitExceeded" }]),
          job("report-0", at(-200), [{ type: "Complete", status: "True" }]),
        ],
        window,
      ),
    ).toMatchObject([
      {
        id: "job:report-1",
        severity: "warning",
        summary: "Job report-1 failed in 60 s",
        detail: "BackoffLimitExceeded",
        object: { kind: "Job", name: "report-1" },
      },
    ]);
  });
});

describe("events", () => {
  const event = (overrides: Record<string, unknown>) => ({
    metadata: { uid: "e-1", namespace: "shop" },
    involvedObject: { kind: "Pod", name: "payments-c-x1y2z", namespace: "shop", uid: "p-1" },
    type: "Warning",
    reason: "BackOff",
    message: "Back-off restarting failed container api",
    firstTimestamp: at(-10),
    lastTimestamp: at(-2),
    count: 7,
    ...overrides,
  });

  it("gives an Event in the window at its first time, with its count", () => {
    expect(eventEntries([event({})], window)).toEqual([
      {
        id: "event:e-1",
        time: at(-10),
        kind: "event",
        severity: "warning",
        object: { apiVersion: "", kind: "Pod", namespace: "shop", name: "payments-c-x1y2z", uid: "p-1" },
        summary: "BackOff: Back-off restarting failed container api",
        detail: `7 times, first ${at(-10)}, last ${at(-2)}`,
        source: "cluster",
        count: 7,
      },
    ]);
  });

  it("puts an Event that repeats since before the window at its last time, and leaves out older ones", () => {
    const [repeating] = eventEntries([event({ firstTimestamp: at(-600) })], window);

    expect(repeating.time).toBe(at(-2));
    expect(repeating.detail).toContain("repeating since before the window");
    expect(eventEntries([event({ firstTimestamp: at(-600), lastTimestamp: at(-90) })], window)).toEqual([]);
  });

  it("reads events.k8s.io fields, and marks a lost pod critical and scaling as scale", () => {
    const [entry] = eventEntries(
      [
        {
          metadata: { uid: "e-2" },
          regarding: { kind: "Pod", name: "p" },
          type: "Warning",
          reason: "Evicted",
          note: "The node was low on memory.",
          eventTime: at(-4),
        },
      ],
      window,
    );

    expect(entry).toMatchObject({
      severity: "critical",
      time: at(-4),
      summary: "Evicted: The node was low on memory.",
    });
    expect(eventEntries([event({ type: "Normal", reason: "ScalingReplicaSet", count: 1 })], window)[0]).toMatchObject({
      kind: "scale",
      severity: "info",
    });
  });

  it("gives a Freelens change Event the id of its change record, so the two merge", () => {
    const [entry] = eventEntries(
      [
        event({
          reason: "FreelensChange",
          type: "Normal",
          message: "Scale x to 2 (by sam; Freelens change record 01abc)",
        }),
      ],
      window,
    );

    expect(entry).toMatchObject({ id: "change:01abc", kind: "change" });
  });

  it("makes a template of a message without its varying parts", () => {
    expect(messageTemplate("Created pod: payments-c5d8f9b7c-x1y2z")).toBe(
      messageTemplate("Created pod: payments-77f6d4c8b9-a9b8c"),
    );
    expect(messageTemplate("Liveness probe failed after 3s")).toBe("Liveness probe failed after #s");
  });
});

describe("pods", () => {
  const pod = {
    metadata: { name: "payments-c-x1y2z", namespace: "shop", uid: "p-1" },
    spec: { nodeName: "node-a" },
    status: {
      containerStatuses: [
        {
          name: "api",
          restartCount: 7,
          lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: at(-1) } },
        },
        {
          name: "sidecar",
          restartCount: 1,
          lastState: { terminated: { reason: "Error", exitCode: 1, finishedAt: at(-300) } },
        },
      ],
    },
  };

  it("gives the last termination of each container in the window; an OOM kill is critical", () => {
    expect(terminationEntries([pod], window)).toEqual([
      {
        id: `restart:p-1:api:${at(-1)}`,
        time: at(-1),
        kind: "oom",
        severity: "critical",
        object: { apiVersion: "v1", kind: "Pod", namespace: "shop", name: "payments-c-x1y2z", uid: "p-1" },
        summary: "Container api OOMKilled (exit 137), 7 restarts",
        source: "cluster",
      },
    ]);
  });

  it("orders the nodes by the trouble of their pods", () => {
    const quiet = { metadata: { uid: "p-2" }, spec: { nodeName: "node-b" } };

    expect(nodesOfPods([quiet, quiet, pod], new Set(["p-1"]))).toEqual(["node-a", "node-b"]);
  });
});

describe("managed fields", () => {
  it("gives a write to a ConfigMap's data and its writer, but no key or value", () => {
    const entries = configDataEntries(
      {
        metadata: {
          name: "settings",
          uid: "cm-1",
          creationTimestamp: at(-600),
          managedFields: [
            { manager: "kubectl-edit", time: at(-20), fieldsV1: { "f:data": { "f:LEVEL": {} } } },
            { manager: "kubectl-label", time: at(-10), fieldsV1: { "f:metadata": { "f:labels": {} } } },
          ],
        },
        data: { LEVEL: "debug" },
      },
      "ConfigMap",
      window,
    );

    expect(entries).toEqual([
      {
        id: `config:cm-1:${at(-20)}`,
        time: at(-20),
        kind: "config",
        severity: "info",
        object: { apiVersion: "v1", kind: "ConfigMap", namespace: undefined, name: "settings", uid: "cm-1" },
        summary: "ConfigMap settings data changed",
        actor: "kubectl-edit",
        source: "cluster",
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain("LEVEL");
  });

  it("gives replica writes only of managers that own nothing else of the spec", () => {
    const scaled = {
      ...deployment,
      metadata: {
        ...deployment.metadata,
        managedFields: [
          { manager: "kubectl", subresource: "scale", time: at(-5), fieldsV1: { "f:spec": { "f:replicas": {} } } },
          {
            manager: "kubectl-client-side-apply",
            time: at(-4),
            fieldsV1: { "f:spec": { "f:replicas": {}, "f:template": {} } },
          },
        ],
      },
    };

    expect(replicaEntries(scaled, "apps/v1", "Deployment", window)).toMatchObject([
      { id: `scale:d-1:${at(-5)}`, summary: "Replicas set to 3", actor: "kubectl" },
    ]);
  });
});

describe("nodes", () => {
  it("gives a node that went not ready, still is, and was cordoned", () => {
    const entries = nodeEntries(
      {
        metadata: { name: "node-a", uid: "n-1" },
        spec: { unschedulable: true, taints: [{ key: "node.kubernetes.io/unschedulable", timeAdded: at(-30) }] },
        status: {
          conditions: [
            { type: "Ready", status: "Unknown", reason: "NodeStatusUnknown", lastTransitionTime: at(-120) },
            { type: "MemoryPressure", status: "False", lastTransitionTime: at(-10) },
          ],
        },
      },
      window,
    );

    expect(entries.map((entry) => [entry.time, entry.severity, entry.summary])).toEqual([
      [at(-120), "critical", "Node node-a not ready (Unknown): NodeStatusUnknown"],
      [at(-30), "warning", "Node node-a cordoned"],
    ]);
  });

  it("gives a node that became ready again in the window", () => {
    expect(
      nodeEntries(
        {
          metadata: { name: "node-a" },
          status: { conditions: [{ type: "Ready", status: "True", lastTransitionTime: at(-3) }] },
        },
        window,
      ),
    ).toMatchObject([{ severity: "info", summary: "Node node-a Ready again" }]);
  });
});

describe("autoscalers", () => {
  const hpa = {
    metadata: { name: "payments", uid: "h-1" },
    spec: { scaleTargetRef: { kind: "Deployment", name: "payments" }, minReplicas: 2, maxReplicas: 10 },
    status: {
      lastScaleTime: at(-7),
      desiredReplicas: 6,
      conditions: [
        { type: "ScalingActive", status: "False", reason: "FailedGetResourceMetric", lastTransitionTime: at(-6) },
        { type: "AbleToScale", status: "True", lastTransitionTime: at(-6) },
      ],
    },
  };

  it("gives the last scale and the conditions that went bad", () => {
    expect(scalesTarget(hpa, "Deployment", "payments")).toBe(true);
    expect(hpaEntries(hpa, window).map((entry) => [entry.severity, entry.summary])).toEqual([
      ["info", "Autoscaler payments scaled to 6 replicas (min 2, max 10)"],
      ["warning", "Autoscaler payments ScalingActive False: FailedGetResourceMetric"],
    ]);
  });
});

describe("helm", () => {
  it("gives the revisions from the labels of the release Secrets, without the payload", () => {
    expect(
      helmRevisionEntries(
        [
          {
            metadata: {
              namespace: "shop",
              creationTimestamp: at(-25),
              labels: { owner: "helm", name: "payments", version: "7", status: "failed", modifiedAt: "1764849600" },
            },
          },
          { metadata: { namespace: "shop", creationTimestamp: at(-25), labels: { owner: "someone" } } },
        ],
        window,
      ),
    ).toMatchObject([
      {
        id: "helm:shop/payments:7",
        severity: "warning",
        summary: "Helm release payments revision 7: failed",
        object: { kind: "HelmRelease", name: "payments", namespace: "shop" },
      },
    ]);
  });

  it("finds the release of a workload from Helm's annotations", () => {
    expect(
      helmReleaseOf({
        metadata: {
          namespace: "shop",
          annotations: { "meta.helm.sh/release-name": "payments", "meta.helm.sh/release-namespace": "apps" },
        },
      }),
    ).toEqual({ name: "payments", namespace: "apps" });
    expect(helmReleaseOf({ metadata: {} })).toBeUndefined();
  });
});

describe("change records", () => {
  it("says who changed what, through which agent, the dry run and the outcome", () => {
    const record: ChangeRecord = {
      id: "01abc",
      actor: { username: "sam", source: "api-server" },
      via: { kind: "agent", provider: "claude", model: "opus", agent: "Claude Code", tool: "scale_workload" },
      approvedBy: "sam",
      target: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments", uid: "d-1" },
      action: "scale",
      summary: "Scale Deployment shop/payments to 2 replicas",
      dryRun: { result: "allowed" },
      outcome: { result: "failed", message: "conflict" },
      startedAt: at(-8),
      finishedAt: at(-8),
    };

    expect(changeRecordEntries([record], window, () => true)).toEqual([
      {
        id: "change:01abc",
        time: at(-8),
        kind: "change",
        severity: "warning",
        object: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments", uid: "d-1" },
        summary: "Scale Deployment shop/payments to 2 replicas — failed",
        detail:
          "dry run: allowed\noutcome: failed (conflict)\nvia Claude Code (opus), tool scale_workload, approved by sam",
        actor: "sam via Claude Code (opus)",
        source: "freelens",
      },
    ]);
    expect(changeRecordEntries([record], window, () => false)).toEqual([]);
  });
});
