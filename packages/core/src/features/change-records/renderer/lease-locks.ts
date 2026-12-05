/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import {
  holderIdentityOf,
  isLockLive,
  isOwnLock,
  lockAutomaticAnnotation,
  lockChatAnnotation,
  lockFromLease,
  lockHostAnnotation,
  lockKindLabel,
  lockLabel,
  lockLeaseName,
  lockLeaseNamespace,
  lockNameLabel,
  lockReasonAnnotation,
  lockScopeFor,
  lockScopeLabel,
  lockTargetAnnotation,
  lockUserAnnotation,
  lockViaAnnotation,
  toLabelValue,
} from "../common/locks";
import { isNotFound, toKubeRequestError } from "./kube-access";

import type { Lock, LockHolder, LockScope, LockTarget } from "../common/locks";
import type { KubeAccess, RawObject } from "./kube-access";

export interface LeaseLocksDependencies {
  readonly kube: KubeAccess;
  readonly now: () => number;
  /** The namespace of the locks of cluster-scoped objects other than a Namespace. */
  readonly clusterScopedNamespace: () => string;
}

export interface TakeLock {
  readonly target: LockTarget;
  readonly holder: LockHolder;
  readonly durationSeconds: number;
  readonly reason: string;
  readonly automatic?: boolean;
  /** Defaults to the scope of the target's kind. */
  readonly scope?: LockScope;
}

export class LockHeldError extends Error {
  constructor(readonly lock: Lock) {
    super(`${lock.holderIdentity} holds the lock until ${new Date(lock.expiresAt).toLocaleString()}`);
  }
}

/** A "2026-01-02T03:04:05.000000Z": a lease's times are MicroTime. */
const microTime = (milliseconds: number) => new Date(milliseconds).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");

const leasesPath = (namespace?: string) =>
  namespace
    ? `/apis/coordination.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/leases`
    : "/apis/coordination.k8s.io/v1/leases";

/** Takes, renews and releases the leases that lock objects. Two clients can never both take one. */
export class LeaseLocks {
  constructor(private readonly dependencies: LeaseLocksDependencies) {}

  /** Every lock in the cluster that Freelens took, live or not. */
  async list(): Promise<Lock[]> {
    const list = await this.dependencies.kube({
      method: "GET",
      path: leasesPath(),
      query: { labelSelector: `${lockLabel}=true` },
    });

    return ((list?.items ?? []) as RawObject[])
      .map((lease) => lockFromLease(lease))
      .filter((lock): lock is Lock => lock !== undefined);
  }

  /**
   * The locks Freelens took in the namespace that holds the lease of `target`: the object's own, its
   * owners' and the namespace's all live there. One namespaced list, so it works for a user who may
   * not list leases cluster-wide. A cluster without the coordination API has no locks.
   */
  async listFor(target: LockTarget): Promise<Lock[]> {
    const { namespace } = this.placement(target);

    try {
      const list = await this.dependencies.kube({
        method: "GET",
        path: leasesPath(namespace),
        query: { labelSelector: `${lockLabel}=true` },
      });

      return ((list?.items ?? []) as RawObject[])
        .map((lease) => lockFromLease(lease))
        .filter((lock): lock is Lock => lock !== undefined);
    } catch (error) {
      if (isNotFound(error)) {
        return [];
      }

      throw toKubeRequestError(error);
    }
  }

  placement(target: LockTarget) {
    return {
      name: lockLeaseName(target),
      namespace: lockLeaseNamespace(target, this.dependencies.clusterScopedNamespace()),
    };
  }

  private leaseBody(take: TakeLock, existing?: RawObject): RawObject {
    const { name, namespace } = this.placement(take.target);
    const now = microTime(this.dependencies.now());
    const holderIdentity = holderIdentityOf(take.holder);
    const sameHolder = existing?.spec?.holderIdentity === holderIdentity;

    return {
      apiVersion: "coordination.k8s.io/v1",
      kind: "Lease",
      metadata: {
        name,
        namespace,
        ...(existing ? { resourceVersion: existing.metadata?.resourceVersion } : {}),
        labels: {
          ...(existing?.metadata?.labels ?? {}),
          [lockLabel]: "true",
          [lockKindLabel]: toLabelValue(take.target.kind),
          [lockNameLabel]: toLabelValue(take.target.name),
          [lockScopeLabel]: take.scope ?? lockScopeFor(take.target.kind),
        },
        annotations: {
          [lockTargetAnnotation]: JSON.stringify(take.target),
          [lockReasonAnnotation]: take.reason,
          [lockUserAnnotation]: take.holder.user,
          [lockViaAnnotation]: take.holder.via,
          [lockHostAnnotation]: take.holder.host,
          ...(take.holder.chatId ? { [lockChatAnnotation]: take.holder.chatId } : {}),
          ...(take.automatic ? { [lockAutomaticAnnotation]: "true" } : {}),
        },
      },
      spec: {
        holderIdentity,
        leaseDurationSeconds: Math.max(1, Math.round(take.durationSeconds)),
        acquireTime: sameHolder && existing?.spec?.acquireTime ? existing.spec.acquireTime : now,
        renewTime: now,
        leaseTransitions: (existing?.spec?.leaseTransitions ?? 0) + (existing && !sameHolder ? 1 : 0),
      },
    };
  }

  private async read(target: LockTarget): Promise<RawObject | undefined> {
    const { name, namespace } = this.placement(target);

    try {
      return await this.dependencies.kube({ method: "GET", path: `${leasesPath(namespace)}/${name}` });
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }

      throw toKubeRequestError(error);
    }
  }

  /**
   * Takes the lock, or renews it when this client holds it. Throws `LockHeldError` when someone
   * else holds it and it is live. The write carries the lease's resourceVersion: of two clients that
   * read the same lease, the second one's write fails, and it reads the lease again.
   */
  async take(take: TakeLock): Promise<Lock> {
    const { namespace } = this.placement(take.target);

    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.read(take.target);
      const existingLock = existing ? lockFromLease(existing) : undefined;

      if (
        existingLock &&
        isLockLive(existingLock, this.dependencies.now()) &&
        !isOwnLock(existingLock, { user: take.holder.user, host: take.holder.host })
      ) {
        throw new LockHeldError(existingLock);
      }

      try {
        const written = existing
          ? await this.dependencies.kube({
              method: "PUT",
              path: `${leasesPath(namespace)}/${existing.metadata.name}`,
              body: this.leaseBody(take, existing),
            })
          : await this.dependencies.kube({ method: "POST", path: leasesPath(namespace), body: this.leaseBody(take) });
        const lock = written && lockFromLease(written);

        if (!lock) {
          throw new Error("The API server did not return the lease");
        }

        return lock;
      } catch (error) {
        const failure = toKubeRequestError(error);

        // Someone else wrote the lease since it was read: read it again.
        if (failure.code === 409) {
          continue;
        }

        throw failure;
      }
    }

    throw new Error("The lease kept changing while taking it; try again.");
  }

  /** Ends a lock this client holds. A lock that changed hands in the meantime stays. */
  async release(lock: Pick<Lock, "leaseName" | "leaseNamespace" | "resourceVersion">): Promise<void> {
    try {
      await this.dependencies.kube({
        method: "DELETE",
        path: `${leasesPath(lock.leaseNamespace)}/${lock.leaseName}`,
        body: lock.resourceVersion ? { preconditions: { resourceVersion: lock.resourceVersion } } : undefined,
      });
    } catch (error) {
      const failure = toKubeRequestError(error);

      if (failure.code !== 404 && failure.code !== 409) {
        throw failure;
      }
    }
  }

  /**
   * Holds a short automatic lock on an object for the time of a change, renewed until released. It
   * takes nothing when a live lock already exists on the object, the user's own or someone else's
   * (who was warned about), or when the user may not write leases: the change goes on without it.
   */
  async hold(target: LockTarget, holder: LockHolder, durationSeconds = 120): Promise<() => Promise<void>> {
    const noop = async () => {};

    try {
      const existing = await this.read(target);
      const existingLock = existing ? lockFromLease(existing) : undefined;

      if (existingLock && isLockLive(existingLock, this.dependencies.now())) {
        return noop;
      }

      const take = () =>
        this.take({ target, holder, durationSeconds, reason: "A change in progress", automatic: true });
      let lock = await take();
      let renewing: Promise<unknown> = Promise.resolve();
      const timer = setInterval(
        () => {
          renewing = take().then(
            (renewed) => {
              lock = renewed;
            },
            () => {},
          );
        },
        (durationSeconds * 1000) / 2,
      );

      return async () => {
        clearInterval(timer);
        // A renewal in flight changes the lease's resourceVersion: release after it, or the delete is refused.
        await renewing;
        await this.release(lock).catch(() => {});
      };
    } catch {
      return noop;
    }
  }
}
