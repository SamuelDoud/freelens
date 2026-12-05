/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { LeaseLocks, LockHeldError } from "./lease-locks";
import { fakeApiServer } from "./test-utils/fake-api-server";

const start = Date.parse("2026-01-02T10:00:00Z");
const leasePath = "/apis/coordination.k8s.io/v1/namespaces/shop/leases/freelens-lock-namespace-shop";

describe("locks as leases", () => {
  let server: ReturnType<typeof fakeApiServer>;
  let now: number;
  let locks: LeaseLocks;

  const sam = { user: "sam", via: "user", host: "laptop" };
  const alex = { user: "alex", via: "claude-code", host: "desk", chatId: "c1" };
  const shop = { apiVersion: "v1", kind: "Namespace", name: "shop" };

  beforeEach(() => {
    server = fakeApiServer();
    now = start;
    locks = new LeaseLocks({ kube: server.kube, now: () => now, clusterScopedNamespace: () => "default" });
  });

  it("takes a lock as a lease named after the target, labelled and annotated with it", async () => {
    const lock = await locks.take({ target: shop, holder: alex, durationSeconds: 900, reason: "Upgrading" });

    expect(lock).toMatchObject({
      leaseName: "freelens-lock-namespace-shop",
      leaseNamespace: "shop",
      scope: "namespace",
      holderIdentity: "alex via claude-code on desk",
      holder: alex,
      reason: "Upgrading",
      expiresAt: start + 900_000,
    });
    expect(server.objects.get(leasePath)?.metadata.labels).toEqual({
      "freelens.app/lock": "true",
      "freelens.app/lock-kind": "Namespace",
      "freelens.app/lock-name": "shop",
      "freelens.app/lock-scope": "namespace",
    });
    expect(server.objects.get(leasePath)?.spec.renewTime).toBe("2026-01-02T10:00:00.000000Z");
    expect((await locks.list()).map((listed) => listed.leaseName)).toEqual(["freelens-lock-namespace-shop"]);
  });

  it("lists the locks of the namespace that holds a target's lease, with one namespaced request", async () => {
    await locks.take({ target: shop, holder: alex, durationSeconds: 900, reason: "" });
    await locks.take({
      target: { apiVersion: "v1", kind: "Namespace", name: "other" },
      holder: alex,
      durationSeconds: 900,
      reason: "",
    });
    server.requests.length = 0;

    const listed = await locks.listFor({ apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "web" });

    expect(listed.map((lock) => lock.leaseName)).toEqual(["freelens-lock-namespace-shop"]);
    expect(server.requests).toEqual([
      {
        method: "GET",
        path: "/apis/coordination.k8s.io/v1/namespaces/shop/leases",
        query: { labelSelector: "freelens.app/lock=true" },
      },
    ]);
  });

  it("lists the locks of a cluster-scoped object in the namespace the settings name", async () => {
    await locks.listFor({ apiVersion: "v1", kind: "Node", name: "n1" });

    expect(server.requests[0].path).toBe("/apis/coordination.k8s.io/v1/namespaces/default/leases");
  });

  it("does not take a live lock someone else holds", async () => {
    await locks.take({ target: shop, holder: alex, durationSeconds: 900, reason: "Upgrading" });

    await expect(locks.take({ target: shop, holder: sam, durationSeconds: 60, reason: "" })).rejects.toBeInstanceOf(
      LockHeldError,
    );
  });

  it("takes over a lock that ran out, with the lease's resourceVersion", async () => {
    await locks.take({ target: shop, holder: alex, durationSeconds: 60, reason: "" });
    const before = server.objects.get(leasePath)!.metadata.resourceVersion;

    now = start + 61_000;

    const lock = await locks.take({ target: shop, holder: sam, durationSeconds: 60, reason: "Mine now" });

    expect(lock.holder.user).toBe("sam");
    expect(server.writes().at(-1)).toMatchObject({ method: "PUT", body: { metadata: { resourceVersion: before } } });
    expect(server.objects.get(leasePath)?.spec.leaseTransitions).toBe(1);
  });

  it("renews the user's own lock, keeping when it was taken", async () => {
    await locks.take({ target: shop, holder: sam, durationSeconds: 60, reason: "" });

    now = start + 30_000;

    const renewed = await locks.take({ target: shop, holder: sam, durationSeconds: 3600, reason: "Longer" });

    expect(renewed).toMatchObject({
      acquiredAt: start,
      renewedAt: start + 30_000,
      expiresAt: start + 30_000 + 3_600_000,
    });
  });

  it("reads the lease again when someone else wrote it in between", async () => {
    await locks.take({ target: shop, holder: sam, durationSeconds: 60, reason: "" });

    const kube = server.kube;
    let raced = false;
    const racing = new LeaseLocks({
      kube: async (request) => {
        if (request.method === "PUT" && !raced) {
          raced = true;
          server.touch(leasePath, (lease) => lease);
        }

        return kube(request);
      },
      now: () => now,
      clusterScopedNamespace: () => "default",
    });

    await expect(racing.take({ target: shop, holder: sam, durationSeconds: 120, reason: "" })).resolves.toMatchObject({
      expiresAt: start + 120_000,
    });
  });

  it("releases a lock only as it was taken", async () => {
    const lock = await locks.take({ target: shop, holder: sam, durationSeconds: 60, reason: "" });

    server.touch(leasePath, (lease) => lease);
    await locks.release(lock);
    expect(server.objects.has(leasePath)).toBe(true);

    await locks.release((await locks.list())[0]);
    expect(server.objects.has(leasePath)).toBe(false);
  });

  it("holds a short automatic lock for a change, and leaves a live lock alone", async () => {
    const web = { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "web" };
    const release = await locks.hold(web, sam, 120);
    const [held] = await locks.list();

    expect(held).toMatchObject({ automatic: true, scope: "subtree", expiresAt: start + 120_000 });

    await release();
    expect(await locks.list()).toEqual([]);

    await locks.take({ target: web, holder: alex, durationSeconds: 900, reason: "Mine" });
    await (await locks.hold(web, sam))();
    expect((await locks.list())[0].holder.user).toBe("alex");
  });

  it("releases the lock after a renewal in flight, not with the version the renewal replaced", async () => {
    vi.useFakeTimers();

    try {
      const web = { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "web" };
      let holdBack: Promise<void> | undefined;
      let renewalStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        renewalStarted = resolve;
      });
      const slowLocks = new LeaseLocks({
        // The renewal is written, but its answer comes late.
        kube: async (request) => {
          const answer = await server.kube(request);

          if (request.method === "PUT" && holdBack) {
            renewalStarted();
            await holdBack;
          }

          return answer;
        },
        now: () => now,
        clusterScopedNamespace: () => "default",
      });
      const release = await slowLocks.hold(web, sam, 120);
      let letRenewalGo!: () => void;

      holdBack = new Promise<void>((resolve) => {
        letRenewalGo = resolve;
      });

      await vi.advanceTimersByTimeAsync(60_000);
      await started;

      const releasing = release();

      letRenewalGo();
      await releasing;

      expect(await slowLocks.list()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
