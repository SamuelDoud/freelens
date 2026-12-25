/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeOfApiWrite } from "./api-writes";
import { ChangePipeline, changeTagOf, classifyDryRunError } from "./change-pipeline";
import { KubeRequestError } from "./kube-access";
import { LeaseLocks } from "./lease-locks";
import { deleteChange, scaleChange } from "./requests";
import { fakeApiServer } from "./test-utils/fake-api-server";

import type { ChangeRecord } from "../common/change-record";
import type { Lock } from "../common/locks";
import type { ChangePipelineDependencies } from "./change-pipeline";
import type { KubeAccess } from "./kube-access";

const now = Date.parse("2026-01-02T10:00:00Z");
const deploymentPath = "/apis/apps/v1/namespaces/shop/deployments/web";

const deployment = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid: "uid-web" },
  spec: { replicas: 2 },
};

const lockOn = (changes: Partial<Lock>): Lock => ({
  leaseName: "l",
  leaseNamespace: "shop",
  scope: "namespace",
  target: { kind: "Namespace", name: "shop" },
  holderIdentity: "alex on desk",
  holder: { user: "alex", via: "user", host: "desk" },
  reason: "Upgrading",
  automatic: false,
  acquiredAt: now - 1000,
  renewedAt: now - 1000,
  expiresAt: now + 60_000,
  ...changes,
});

describe("the change pipeline", () => {
  let server: ReturnType<typeof fakeApiServer>;
  let records: ChangeRecord[];
  let locks: Lock[];
  let dependencies: ChangePipelineDependencies;
  let pipeline: ChangePipeline;
  let released: number;

  beforeEach(() => {
    server = fakeApiServer();
    server.put(deploymentPath, deployment);
    records = [];
    locks = [];
    released = 0;
    dependencies = {
      kube: server.kube,
      actor: async () => ({ username: "sam", source: "api-server" }),
      host: async () => "laptop",
      locks: async () => locks,
      holdLock: vi.fn(async () => async () => {
        released++;
      }),
      record: async (record) => void records.push(record),
      ask: vi.fn(async () => true),
      now: () => now,
      newId: () => "record-1",
    };
    pipeline = new ChangePipeline(dependencies);
  });

  const web = () => ({ ...server.objects.get(deploymentPath)!, selfLink: deploymentPath }) as never;

  it("tries the change in a dry run and shows its diff, changing nothing", async () => {
    const prepared = await pipeline.prepare(scaleChange(web(), 5, 2));

    expect(prepared.dryRun).toEqual({ result: "allowed" });
    expect(prepared.diff).toContain("-  replicas: 2");
    expect(prepared.diff).toContain("+  replicas: 5");
    expect(server.writes()).toEqual([]);
    expect(server.objects.get(deploymentPath)?.spec.replicas).toBe(2);
  });

  it("makes the change with the resourceVersion that was seen, and records it", async () => {
    const seen = server.objects.get(deploymentPath)!.metadata.resourceVersion;
    const result = await pipeline.run(scaleChange(web(), 5, 2));

    expect(result.outcome).toMatchObject({ result: "succeeded" });
    expect(server.objects.get(deploymentPath)?.spec.replicas).toBe(5);
    expect(server.writes()).toEqual([
      expect.objectContaining({
        method: "PATCH",
        path: `${deploymentPath}/scale`,
        contentType: "application/merge-patch+json",
        body: { spec: { replicas: 5 }, metadata: { resourceVersion: seen } },
        changeTag: "via=user; record=record-1",
      }),
    ]);
    expect(records).toEqual([
      expect.objectContaining({
        id: "record-1",
        actor: { username: "sam", source: "api-server" },
        via: { kind: "user" },
        approvedBy: "sam",
        target: expect.objectContaining({ kind: "Deployment", name: "web", uid: "uid-web" }),
        action: "scale",
        dryRun: { result: "allowed" },
        outcome: expect.objectContaining({ result: "succeeded" }),
      }),
    ]);
    expect(released).toBe(1);
  });

  it("names the agent, model, chat and tool of an agent's change in its record", async () => {
    await pipeline.run({
      ...scaleChange(web(), 5, 2),
      via: { kind: "agent", provider: "claude", model: "haiku", chatId: "chat-9", tool: "scale_workload" },
    });

    expect(records[0].via).toEqual({
      kind: "agent",
      provider: "claude",
      model: "haiku",
      chatId: "chat-9",
      tool: "scale_workload",
      agent: "Claude Code",
    });
  });

  it("does not name an approver for a change the user cancelled", async () => {
    locks.push(lockOn({}));
    dependencies = { ...dependencies, ask: vi.fn(async () => false) };
    pipeline = new ChangePipeline(dependencies);
    await pipeline.run(scaleChange(web(), 5, 2));

    expect(records[0]).toMatchObject({ outcome: { result: "cancelled" } });
    expect(records[0].approvedBy).toBeUndefined();
  });

  it("puts the precondition into a JSON patch and a delete", async () => {
    const seen = server.objects.get(deploymentPath)!.metadata.resourceVersion;

    await pipeline.run({
      action: "patch",
      target: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "web" },
      objectPath: deploymentPath,
      summary: "Patch",
      writes: [
        {
          method: "PATCH",
          path: deploymentPath,
          patchType: "json",
          body: [{ op: "replace", path: "/spec/replicas", value: 3 }],
        },
      ],
    });

    expect(server.writes()[0].body).toEqual([
      { op: "replace", path: "/metadata/resourceVersion", value: seen },
      { op: "replace", path: "/spec/replicas", value: 3 },
    ]);

    const current = server.objects.get(deploymentPath)!.metadata.resourceVersion;

    await pipeline.run(deleteChange(web()));

    expect(server.writes()[1]).toMatchObject({
      method: "DELETE",
      body: { propagationPolicy: "Background", preconditions: { resourceVersion: current } },
    });
    expect(server.objects.has(deploymentPath)).toBe(false);
  });

  it("keeps an object while it asks whether to delete it, and when the answer is no", async () => {
    const prepared = await pipeline.prepare(deleteChange(web()));

    expect(prepared.dryRun).toEqual({ result: "allowed" });
    expect(server.objects.has(deploymentPath)).toBe(true);

    const confirm = vi.fn(async () => {
      expect(server.objects.has(deploymentPath)).toBe(true);

      return false;
    });

    await pipeline.run(deleteChange(web()), confirm);

    expect(confirm).toHaveBeenCalledOnce();
    expect(server.objects.has(deploymentPath)).toBe(true);
    expect(server.writes()).toEqual([]);
  });

  it("deletes an object once, after a yes", async () => {
    const result = await pipeline.run(
      deleteChange(web()),
      vi.fn(async () => true),
    );

    expect(result.outcome.result).toBe("succeeded");
    expect(server.writes()).toHaveLength(1);
    expect(server.objects.has(deploymentPath)).toBe(false);
  });

  it("shows a denial, and does not make a change its dry run denied", async () => {
    server.deny((_, object) => (object?.spec?.replicas > 5 ? "replicas must be at most 5" : undefined));

    const prepared = await pipeline.prepare(scaleChange(web(), 8, 2));

    expect(prepared.dryRun).toEqual({ result: "denied", message: "replicas must be at most 5" });
    expect(prepared.diff).toBe("");

    const confirm = vi.fn(async () => true);
    const result = await pipeline.run(scaleChange(web(), 8, 2), confirm);

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ dryRun: prepared.dryRun }));
    expect(result.outcome).toEqual({
      result: "failed",
      message: "Not made: the dry run was denied: replicas must be at most 5",
    });
    expect(server.writes()).toEqual([]);
    expect(records[0].outcome.result).toBe("failed");
  });

  it.each([
    [new KubeRequestError('admission webhook "audit.example.com" does not support dry run', 400), "unavailable"],
    [new KubeRequestError("the server is currently unable to handle the request", 503), "unavailable"],
    [new KubeRequestError("forbidden: User cannot patch", 403), "denied"],
    [new KubeRequestError("connection refused"), "unavailable"],
  ])("classifies the dry run's error %s as %s", (error, result) => {
    expect(classifyDryRunError(error).result).toBe(result);
  });

  it("shows the change on top of what is there when the object changed since it was seen", async () => {
    const seen = server.objects.get(deploymentPath)!.metadata.resourceVersion;

    server.touch(deploymentPath, (object) => ({ ...object, metadata: { ...object.metadata, labels: { a: "b" } } }));

    const prepared = await pipeline.prepare({ ...scaleChange(web(), 5, 2), seenResourceVersion: seen });

    expect(prepared.conflict).toMatchObject({
      seenResourceVersion: seen,
      currentResourceVersion: server.objects.get(deploymentPath)!.metadata.resourceVersion,
    });
    expect(prepared.dryRun.result).toBe("allowed");
    expect(prepared.resourceVersion).toBe(server.objects.get(deploymentPath)!.metadata.resourceVersion);
  });

  it("reads the object again after a conflict, and asks again before it writes", async () => {
    const confirm = vi
      .fn()
      .mockImplementationOnce(async () => {
        // Someone else changes the object while the user looks at the confirmation.
        server.touch(deploymentPath, (object) => ({ ...object, spec: { replicas: 4 } }));

        return true;
      })
      .mockImplementationOnce(async () => true);

    const result = await pipeline.run(scaleChange(web(), 5, 2), confirm);

    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0].conflict).toBeDefined();
    expect(confirm.mock.calls[1][0].diff).toContain("-  replicas: 4");
    expect(confirm.mock.calls[1][0].conflict.changedSinceSeen).toContain("+  replicas: 4");
    expect(result.outcome.result).toBe("succeeded");
    expect(records).toHaveLength(1);
    expect(server.objects.get(deploymentPath)?.spec.replicas).toBe(5);
  });

  it("makes the change with the new version when only the status changed since it was seen", async () => {
    const confirm = vi.fn().mockImplementationOnce(async () => {
      server.touch(deploymentPath, (object) => ({ ...object, status: { readyReplicas: 1 } }));

      return true;
    });

    const result = await pipeline.run(scaleChange(web(), 5, 2), confirm);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(result.outcome.result).toBe("succeeded");
    expect(server.objects.get(deploymentPath)?.spec.replicas).toBe(5);
  });

  it("records a conflict the user gives up on", async () => {
    const confirm = vi
      .fn()
      .mockImplementationOnce(async () => {
        server.touch(deploymentPath, (object) => ({ ...object, spec: { replicas: 4 } }));

        return true;
      })
      .mockImplementationOnce(async () => false);

    const result = await pipeline.run(scaleChange(web(), 5, 2), confirm);

    expect(result.outcome.result).toBe("cancelled");
    expect(records.map((record) => record.outcome.result)).toEqual(["cancelled"]);
  });

  it("asks about someone else's lock on the namespace even without a confirmation, and stops on no", async () => {
    locks = [lockOn({})];
    vi.mocked(dependencies.ask).mockResolvedValue(false);

    const result = await pipeline.run(scaleChange(web(), 5, 2));

    expect(dependencies.ask).toHaveBeenCalledWith(expect.objectContaining({ locks }));
    expect(result.outcome.result).toBe("cancelled");
    expect(server.writes()).toEqual([]);
  });

  it("does not ask about the user's own lock, nor about one that ran out", async () => {
    locks = [lockOn({ holder: { user: "sam", via: "user", host: "laptop" } }), lockOn({ expiresAt: now - 1 })];

    await pipeline.run(scaleChange(web(), 5, 2));

    expect(dependencies.ask).not.toHaveBeenCalled();
  });

  it("finds a lock on a Pod's Deployment through the Pod's ReplicaSet", async () => {
    server.put("/apis/apps/v1/namespaces/shop/replicasets/web-x", {
      kind: "ReplicaSet",
      metadata: { name: "web-x", namespace: "shop", ownerReferences: [{ kind: "Deployment", name: "web" }] },
    });
    server.put("/api/v1/namespaces/shop/pods/web-x-1", {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "web-x-1", namespace: "shop", ownerReferences: [{ kind: "ReplicaSet", name: "web-x" }] },
    });
    locks = [lockOn({ scope: "subtree", target: { kind: "Deployment", namespace: "shop", name: "web" } })];

    const prepared = await pipeline.prepare(
      deleteChange({
        ...server.objects.get("/api/v1/namespaces/shop/pods/web-x-1")!,
        selfLink: "/api/v1/namespaces/shop/pods/web-x-1",
      } as never),
    );

    expect(prepared.owners).toEqual([
      { kind: "ReplicaSet", name: "web-x" },
      { kind: "Deployment", name: "web" },
    ]);
    expect(prepared.locks).toHaveLength(1);
  });

  describe("when the user may not list leases cluster-wide", () => {
    let leaseLocks: LeaseLocks;

    beforeEach(() => {
      leaseLocks = new LeaseLocks({
        kube: async (request) => {
          if (request.path === "/apis/coordination.k8s.io/v1/leases") {
            throw new KubeRequestError("leases is forbidden", 403, "Forbidden");
          }

          return server.kube(request);
        },
        now: () => now,
        clusterScopedNamespace: () => "default",
      });

      dependencies = { ...dependencies, locks: (target) => leaseLocks.listFor(target) };
      pipeline = new ChangePipeline(dependencies);
    });

    it("a change under a lock in its namespace asks", async () => {
      await leaseLocks.take({
        target: { apiVersion: "v1", kind: "Namespace", name: "shop" },
        holder: { user: "alex", via: "user", host: "desk" },
        durationSeconds: 900,
        reason: "Upgrading",
      });

      const prepared = await pipeline.prepare(scaleChange(web(), 5, 2));

      expect(prepared.locks).toHaveLength(1);
      expect(prepared.locksUnknown).toBeUndefined();
    });
  });

  it("a lock read that fails asks with the reason", async () => {
    dependencies = {
      ...dependencies,
      locks: async () => {
        throw new KubeRequestError("leases is forbidden", 403, "Forbidden");
      },
    };
    pipeline = new ChangePipeline(dependencies);
    const ask = dependencies.ask as ReturnType<typeof vi.fn>;

    const prepared = await pipeline.prepare(scaleChange(web(), 5, 2));
    await pipeline.run(scaleChange(web(), 5, 2));

    expect(prepared.locksUnknown).toBe("leases is forbidden");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("does not fail a change whose diff cannot be made", async () => {
    // A function in the answer cannot be copied, which the diff does first.
    pipeline = new ChangePipeline({
      ...dependencies,
      kube: async (request) => {
        const answer = await server.kube(request);

        return request.method === "GET" ? { ...answer, spec: { ...answer?.spec, broken: () => {} } } : answer;
      },
    });

    const prepared = await pipeline.prepare(scaleChange(web(), 5, 2));

    expect(prepared.dryRun.result).toBe("allowed");
    expect(prepared.diff).toMatch(/^\(the diff could not be made: /);
  });

  it("never records a Secret's values", async () => {
    const secretPath = "/api/v1/namespaces/shop/secrets/db";

    server.put(secretPath, {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "db", namespace: "shop" },
      data: { password: "b2xk" },
    });

    await pipeline.run({
      action: "edit",
      target: { apiVersion: "v1", kind: "Secret", namespace: "shop", name: "db" },
      objectPath: secretPath,
      summary: "Edit Secret shop/db",
      writes: [{ method: "PATCH", path: secretPath, patchType: "merge", body: { data: { password: "bmV3" } } }],
    });

    expect(records[0].diff).toContain("<redacted, new value>");
    expect(JSON.stringify(records)).not.toMatch(/b2xk|bmV3/);
  });

  it("tags an agent's requests with the agent and the record", () => {
    expect(changeTagOf("r1", { kind: "agent", provider: "claude", model: "opus" })).toBe(
      "via=agent; agent=claude-code; model=opus; record=r1",
    );
  });

  it("creates an object, with nothing before it", async () => {
    const result = await pipeline.run({
      action: "create",
      target: { apiVersion: "v1", kind: "ConfigMap", namespace: "shop", name: "c" },
      summary: "Create ConfigMap shop/c",
      writes: [
        {
          method: "POST",
          path: "/api/v1/namespaces/shop/configmaps",
          body: { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "c", namespace: "shop" }, data: { a: "1" } },
        },
      ],
    });

    expect(result.outcome.result).toBe("succeeded");
    expect(
      result.record.diff
        ?.split("\n")
        .slice(1)
        .every((line) => line.startsWith("+")),
    ).toBe(true);
    expect(dependencies.holdLock).not.toHaveBeenCalled();
  });

  it("sends nothing when the user cancels while the lock is taken, and gives the lock back", async () => {
    let isCancelled = false;

    vi.mocked(dependencies.holdLock).mockImplementationOnce(async () => {
      isCancelled = true;

      return async () => {
        released++;
      };
    });

    const prepared = await pipeline.prepare(scaleChange(web(), 5, 2));
    const result = await pipeline.commit(prepared, undefined, () => isCancelled);

    expect(result.outcome.result).toBe("cancelled");
    expect(server.writes()).toEqual([]);
    expect(records.map(({ outcome }) => outcome.result)).toEqual(["cancelled"]);
    expect(released).toBe(1);
  });

  it("does not delete an object in the dry run behind a gateway that strips the body of a DELETE", async () => {
    const throughGateway = new ChangePipeline({
      ...dependencies,
      kube: (request) => server.kube(request.method === "DELETE" ? { ...request, body: undefined } : request),
    });
    const prepared = await throughGateway.prepare(deleteChange(web()));

    expect(prepared.dryRun).toEqual({ result: "allowed" });
    expect(server.objects.has(deploymentPath)).toBe(true);
  });

  describe("a delete that an extension sends through the frame's API", () => {
    const configMaps = "/api/v1/namespaces/shop/configmaps";
    const send = (path: string, data?: unknown) => pipeline.run(changeOfApiWrite({ method: "del", path, data }, [])!);

    beforeEach(() => {
      for (const [name, app] of [
        ["a", "web"],
        ["b", "web"],
        ["c", "db"],
      ]) {
        server.put(`${configMaps}/${name}`, {
          apiVersion: "v1",
          kind: "ConfigMap",
          metadata: { name, namespace: "shop", uid: `uid-${name}`, labels: { app } },
          data: { password: "hunter2" },
        });
      }
    });

    const left = () =>
      [...server.objects.keys()].filter((path) => path.startsWith(configMaps)).map((path) => path.at(-1));

    it("deletes only what the selector of a collection delete matches, and records it by name", async () => {
      const result = await send(`${configMaps}?labelSelector=app%3Dweb`);

      expect(result.outcome.result).toBe("succeeded");
      expect(left()).toEqual(["c"]);
      expect(result.record).toMatchObject({
        summary: "Delete Configmaps shop/* with app=web",
        target: { namespace: "shop", name: "*" },
      });
      expect(result.record.diff).toContain("-  - shop/a\n-  - shop/b");
      expect(JSON.stringify(records)).not.toContain("hunter2");
    });

    it("asks about a lock on one of the objects of a collection delete", async () => {
      locks = [
        lockOn({ scope: "object", target: { kind: "Configmaps", namespace: "shop", name: "b" } }),
        lockOn({ scope: "object", target: { kind: "Configmaps", namespace: "shop", name: "c" } }),
      ];
      vi.mocked(dependencies.ask).mockResolvedValue(false);

      const result = await send(`${configMaps}?labelSelector=app%3Dweb`);

      expect(result.prepared.locks.map((lock) => lock.target.name)).toEqual(["b"]);
      expect(result.outcome.result).toBe("cancelled");
      expect(left()).toEqual(["a", "b", "c"]);
    });

    it("asks when the objects of a collection delete cannot be listed", async () => {
      const kube: KubeAccess = async (request) => {
        if (request.method === "GET" && request.path === configMaps) throw new KubeRequestError("forbidden", 403);

        return server.kube(request);
      };

      pipeline = new ChangePipeline({ ...dependencies, kube });
      vi.mocked(dependencies.ask).mockResolvedValue(false);
      await send(configMaps);

      expect(dependencies.ask).toHaveBeenCalledTimes(1);
      expect(left()).toEqual(["a", "b", "c"]);
    });

    it.each([
      ["uid", { uid: "uid-before" }],
      ["resourceVersion", { resourceVersion: "1" }],
    ])(
      "does not delete an object that is not the one its %s precondition names, nor asks to",
      async (_, preconditions) => {
        const result = await send(`${configMaps}/a`, { preconditions });

        expect(result.outcome).toMatchObject({ result: "failed" });
        expect(dependencies.ask).not.toHaveBeenCalled();
        expect(left()).toEqual(["a", "b", "c"]);
      },
    );

    it("deletes an object that its preconditions name, and sends them along", async () => {
      await send(`${configMaps}/a`, { preconditions: { uid: "uid-a" }, propagationPolicy: "Orphan" });

      expect(left()).toEqual(["b", "c"]);
      expect(server.writes().at(-1)?.body).toMatchObject({
        propagationPolicy: "Orphan",
        preconditions: { uid: "uid-a", resourceVersion: expect.any(String) },
      });
    });
  });
});
