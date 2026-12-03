/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  blockingLocks,
  fnv1a64,
  impliedOwners,
  isLockLive,
  lockCovers,
  lockFromLease,
  lockLeaseName,
  lockLeaseNamespace,
  lockScopeFor,
  toLabelValue,
} from "./locks";

import type { Lock } from "./locks";

const now = Date.parse("2026-01-02T10:00:00Z");

const lock = (changes: Partial<Lock> = {}): Lock => ({
  leaseName: "freelens-lock-deployment-web",
  leaseNamespace: "shop",
  scope: "subtree",
  target: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "web" },
  holderIdentity: "alex on desk",
  holder: { user: "alex", via: "user", host: "desk" },
  reason: "Migrating",
  automatic: false,
  acquiredAt: now - 60_000,
  renewedAt: now - 60_000,
  expiresAt: now + 60_000,
  ...changes,
});

describe("lease names", () => {
  it("is readable when it fits a DNS label", () => {
    expect(lockLeaseName({ kind: "Deployment", namespace: "shop", name: "web" })).toBe("freelens-lock-deployment-web");
  });

  it("is cut and hashed when it is longer than 63 characters, and stays the same", () => {
    const target = { kind: "Deployment", namespace: "shop", name: "a".repeat(80) };
    const name = lockLeaseName(target);

    expect(name.length).toBeLessThanOrEqual(63);
    expect(name).toMatch(/^freelens-lock-deployment-a+-[0-9a-f]{12}$/);
    expect(lockLeaseName(target)).toBe(name);
    expect(lockLeaseName({ ...target, namespace: "other" })).not.toBe(name);
  });

  it("is hashed when the name has characters a label cannot", () => {
    expect(lockLeaseName({ kind: "ClusterRole", name: "system:admin" })).toMatch(
      /^freelens-lock-clusterrole-system-admin-[0-9a-f]{12}$/,
    );
  });

  it("hashes the same in every process", () => {
    expect(fnv1a64("")).toBe("cbf29ce484222325");
    expect(fnv1a64("a")).toBe("af63dc4c8601ec8c");
  });

  it("places a lease in the target's namespace, a Namespace's in itself, others in the configured one", () => {
    expect(lockLeaseNamespace({ kind: "Pod", namespace: "shop", name: "p" }, "default")).toBe("shop");
    expect(lockLeaseNamespace({ kind: "Namespace", name: "shop" }, "default")).toBe("shop");
    expect(lockLeaseNamespace({ kind: "Node", name: "n1" }, "ops")).toBe("ops");
  });

  it("makes label values", () => {
    expect(toLabelValue("system:admin")).toBe("system-admin");
    expect(toLabelValue(`-${"x".repeat(80)}`)).toHaveLength(62);
  });
});

describe("lock scopes", () => {
  it("covers a namespace's objects and the namespace", () => {
    const namespaceLock = lock({ scope: "namespace", target: { kind: "Namespace", name: "shop" } });

    expect(lockScopeFor("Namespace")).toBe("namespace");
    expect(lockCovers(namespaceLock, { kind: "Pod", namespace: "shop", name: "p" })).toBe(true);
    expect(lockCovers(namespaceLock, { kind: "Namespace", name: "shop" })).toBe(true);
    expect(lockCovers(namespaceLock, { kind: "Pod", namespace: "other", name: "p" })).toBe(false);
  });

  it("covers a workload and what it owns", () => {
    expect(lockScopeFor("Deployment")).toBe("subtree");
    expect(lockCovers(lock(), { kind: "Deployment", namespace: "shop", name: "web" })).toBe(true);
    expect(
      lockCovers(lock(), {
        kind: "Pod",
        namespace: "shop",
        name: "web-abc-1",
        owners: [
          { kind: "ReplicaSet", name: "web-abc" },
          { kind: "Deployment", name: "web" },
        ],
      }),
    ).toBe(true);
    expect(lockCovers(lock(), { kind: "Deployment", namespace: "shop", name: "api" })).toBe(false);
    expect(
      lockCovers(lock(), { kind: "Pod", namespace: "other", name: "x", owners: [{ kind: "Deployment", name: "web" }] }),
    ).toBe(false);
  });

  it("covers only the object itself for other kinds", () => {
    const objectLock = lock({ scope: "object", target: { kind: "ConfigMap", namespace: "shop", name: "settings" } });

    expect(lockScopeFor("ConfigMap")).toBe("object");
    expect(lockCovers(objectLock, { kind: "ConfigMap", namespace: "shop", name: "settings" })).toBe(true);
    expect(lockCovers(objectLock, { kind: "Secret", namespace: "shop", name: "settings" })).toBe(false);
  });

  it("ends when the lease is not renewed in time", () => {
    expect(isLockLive(lock(), now)).toBe(true);
    expect(isLockLive(lock(), now + 61_000)).toBe(false);
    expect(isLockLive(lock({ holderIdentity: "" }), now)).toBe(false);
  });

  it("blocks only for the live locks of others", () => {
    const object = { kind: "Deployment", namespace: "shop", name: "web" };

    expect(blockingLocks([lock()], object, { user: "sam", host: "laptop" }, now)).toHaveLength(1);
    expect(blockingLocks([lock()], object, { user: "alex", host: "desk" }, now)).toHaveLength(0);
    expect(blockingLocks([lock({ expiresAt: now - 1 })], object, { user: "sam", host: "laptop" }, now)).toHaveLength(0);
  });

  it("finds a Pod's Deployment from its ReplicaSet's name", () => {
    expect(
      impliedOwners({
        metadata: {
          labels: { "pod-template-hash": "abc12" },
          ownerReferences: [{ kind: "ReplicaSet", name: "web-abc12" }],
        },
      }),
    ).toEqual([
      { kind: "ReplicaSet", name: "web-abc12" },
      { kind: "Deployment", name: "web" },
    ]);
  });
});

describe("reading a lease", () => {
  const lease = {
    metadata: {
      name: "freelens-lock-namespace-shop",
      namespace: "shop",
      resourceVersion: "7",
      labels: { "freelens.app/lock": "true", "freelens.app/lock-scope": "namespace" },
      annotations: {
        "freelens.app/lock-target": JSON.stringify({ kind: "Namespace", name: "shop" }),
        "freelens.app/lock-reason": "Upgrade",
        "freelens.app/lock-user": "alex",
        "freelens.app/lock-via": "claude-code",
        "freelens.app/lock-host": "desk",
      },
    },
    spec: {
      holderIdentity: "alex via claude-code on desk",
      leaseDurationSeconds: 900,
      acquireTime: "2026-01-02T09:00:00.000000Z",
      renewTime: "2026-01-02T09:55:00.000000Z",
    },
  };

  it("reads the lock of a lease Freelens took", () => {
    expect(lockFromLease(lease)).toMatchObject({
      scope: "namespace",
      target: { kind: "Namespace", name: "shop" },
      holder: { user: "alex", via: "claude-code", host: "desk" },
      reason: "Upgrade",
      expiresAt: Date.parse("2026-01-02T10:10:00Z"),
    });
  });

  it("ignores other leases", () => {
    expect(lockFromLease({ ...lease, metadata: { ...lease.metadata, labels: {} } })).toBeUndefined();
    expect(lockFromLease({ metadata: { labels: { "freelens.app/lock": "true" } }, spec: {} })).toBeUndefined();
  });
});
