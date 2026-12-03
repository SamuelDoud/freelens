/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * A lock is a coordination.k8s.io/v1 Lease that says someone is working on an object. It does not
 * stop anyone: Freelens warns whoever is about to change a covered object and asks them first. A
 * lease ends on its own when it is not renewed, so the lock of a laptop that went away ends too.
 */

/** What a lock covers: the object alone, the object and what it owns, or a whole namespace. */
export type LockScope = "object" | "subtree" | "namespace";

export interface LockTarget {
  readonly apiVersion?: string;
  readonly kind: string;
  /** The namespace of a namespaced object; none for a Namespace or another cluster-scoped object. */
  readonly namespace?: string;
  readonly name: string;
}

/** Who holds a lock, as the lease's annotations say. */
export interface LockHolder {
  /** The Kubernetes user. */
  readonly user: string;
  /** "user", or the AI agent that acts for the user. */
  readonly via: string;
  readonly host: string;
  readonly chatId?: string;
}

export interface Lock {
  readonly leaseName: string;
  readonly leaseNamespace: string;
  readonly resourceVersion?: string;
  readonly scope: LockScope;
  readonly target: LockTarget;
  readonly holderIdentity: string;
  readonly holder: LockHolder;
  readonly reason: string;
  /** Taken by Freelens for the time of one change, not by a person. */
  readonly automatic: boolean;
  readonly acquiredAt: number;
  readonly renewedAt: number;
  readonly expiresAt: number;
}

export const lockLabel = "freelens.app/lock";
export const lockKindLabel = "freelens.app/lock-kind";
export const lockNameLabel = "freelens.app/lock-name";
export const lockScopeLabel = "freelens.app/lock-scope";
export const lockTargetAnnotation = "freelens.app/lock-target";
export const lockReasonAnnotation = "freelens.app/lock-reason";
export const lockUserAnnotation = "freelens.app/lock-user";
export const lockViaAnnotation = "freelens.app/lock-via";
export const lockHostAnnotation = "freelens.app/lock-host";
export const lockChatAnnotation = "freelens.app/lock-chat-id";
export const lockAutomaticAnnotation = "freelens.app/lock-automatic";

/** The kinds whose lock can cover what they own: their ReplicaSets, Jobs and Pods. */
export const subtreeKinds: ReadonlySet<string> = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "CronJob",
  "Job",
]);

/** The scope a lock on an object of this kind has. */
export const lockScopeFor = (kind: string): LockScope =>
  kind === "Namespace" ? "namespace" : subtreeKinds.has(kind) ? "subtree" : "object";

const maxNameLength = 63;

/** FNV-1a over 64 bits: short, stable and the same in every process, which is all a name needs. */
export const fnv1a64 = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;

  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }

  return hash.toString(16).padStart(16, "0");
};

const dnsLabelPart = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * The name of the lease that locks an object: the same for everyone, so that two clients that lock
 * the same object compete for one lease. "freelens-lock-<kind>-<name>", or, when that is longer than
 * a DNS label, its start and a hash of the whole target.
 */
export const lockLeaseName = (target: LockTarget): string => {
  const readable = `freelens-lock-${dnsLabelPart(target.kind)}-${dnsLabelPart(target.name)}`.replace(/-$/, "");

  if (readable.length <= maxNameLength && dnsLabelPart(target.name) === target.name) {
    return readable;
  }

  const hash = fnv1a64(`${target.kind}/${target.namespace ?? ""}/${target.name}`).slice(0, 12);

  return `${readable.slice(0, maxNameLength - hash.length - 1).replace(/-+$/, "")}-${hash}`;
};

/**
 * The namespace of the lease that locks an object: the object's own, a Namespace's lease lives in
 * that namespace, and any other cluster-scoped object's in the namespace the cluster's settings name.
 */
export const lockLeaseNamespace = (target: LockTarget, clusterScopedNamespace: string): string =>
  target.namespace ?? (target.kind === "Namespace" ? target.name : clusterScopedNamespace);

/** A label value: at most 63 characters of [A-Za-z0-9-_.], starting and ending alphanumeric. */
export const toLabelValue = (text: string): string => {
  const cleaned = text.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 63);

  return cleaned.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9]+$/, "");
};

/** "sam@corp via Claude Code on laptop": what kubectl shows as the holder of the lease. */
export const holderIdentityOf = (holder: LockHolder) =>
  `${holder.user}${holder.via === "user" ? "" : ` via ${holder.via}`} on ${holder.host}`;

type RawObject = Record<string, any>;

const parseTime = (value: unknown) => (typeof value === "string" ? Date.parse(value) : Number.NaN);

/** The lock a lease holds, or undefined for a lease that Freelens did not take. */
export const lockFromLease = (lease: RawObject): Lock | undefined => {
  const metadata = lease?.metadata ?? {};
  const labels = metadata.labels ?? {};
  const annotations = metadata.annotations ?? {};
  const spec = lease?.spec ?? {};

  if (labels[lockLabel] !== "true") {
    return undefined;
  }

  let target: LockTarget | undefined;

  try {
    const parsed = JSON.parse(annotations[lockTargetAnnotation] ?? "");

    if (parsed && typeof parsed.kind === "string" && typeof parsed.name === "string") {
      target = {
        apiVersion: typeof parsed.apiVersion === "string" ? parsed.apiVersion : undefined,
        kind: parsed.kind,
        namespace: typeof parsed.namespace === "string" && parsed.namespace ? parsed.namespace : undefined,
        name: parsed.name,
      };
    }
  } catch {
    target = undefined;
  }

  if (!target) {
    return undefined;
  }

  const renewedAt = parseTime(spec.renewTime);
  const acquiredAt = parseTime(spec.acquireTime);
  const duration = typeof spec.leaseDurationSeconds === "number" ? spec.leaseDurationSeconds : 0;
  const scope = labels[lockScopeLabel];

  return {
    leaseName: String(metadata.name ?? ""),
    leaseNamespace: String(metadata.namespace ?? ""),
    resourceVersion: metadata.resourceVersion,
    scope: scope === "namespace" || scope === "subtree" ? scope : "object",
    target,
    holderIdentity: String(spec.holderIdentity ?? ""),
    holder: {
      user: String(annotations[lockUserAnnotation] ?? spec.holderIdentity ?? ""),
      via: String(annotations[lockViaAnnotation] ?? "user"),
      host: String(annotations[lockHostAnnotation] ?? ""),
      chatId: annotations[lockChatAnnotation] || undefined,
    },
    reason: String(annotations[lockReasonAnnotation] ?? ""),
    automatic: annotations[lockAutomaticAnnotation] === "true",
    acquiredAt: Number.isFinite(acquiredAt) ? acquiredAt : renewedAt,
    renewedAt,
    expiresAt: Number.isFinite(renewedAt) ? renewedAt + duration * 1000 : Number.NaN,
  };
};

/** A lock is live until its lease's renew time plus its duration; a lease nobody holds is not. */
export const isLockLive = (lock: Lock, now: number) =>
  lock.holderIdentity !== "" && Number.isFinite(lock.expiresAt) && lock.expiresAt > now;

/** An object, and the objects that own it, nearest first: a Pod's ReplicaSet, then its Deployment. */
export interface LockCandidate {
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
  readonly owners?: readonly { readonly kind: string; readonly name: string }[];
}

const sameObject = (left: { kind: string; namespace?: string; name: string }, right: LockTarget) =>
  left.kind === right.kind && left.name === right.name && (left.namespace ?? "") === (right.namespace ?? "");

/** Whether a lock covers an object: the object itself, an object that owns it, or its namespace. */
export const lockCovers = (lock: Lock, object: LockCandidate): boolean => {
  switch (lock.scope) {
    case "namespace":
      return lock.target.kind === "Namespace"
        ? object.namespace === lock.target.name || (object.kind === "Namespace" && object.name === lock.target.name)
        : sameObject(object, lock.target);
    case "subtree":
      return (
        sameObject(object, lock.target) ||
        (object.namespace === lock.target.namespace &&
          (object.owners ?? []).some((owner) => owner.kind === lock.target.kind && owner.name === lock.target.name))
      );
    default:
      return sameObject(object, lock.target);
  }
};

/** Whether this client holds a lock: the same Kubernetes user on the same computer. */
export const isOwnLock = (lock: Lock, me: { readonly user: string; readonly host: string }) =>
  lock.holder.user === me.user && lock.holder.host === me.host;

/** The live locks of others that cover an object. */
export const blockingLocks = (
  locks: readonly Lock[],
  object: LockCandidate,
  me: { readonly user: string; readonly host: string },
  now: number,
) => locks.filter((lock) => isLockLive(lock, now) && !isOwnLock(lock, me) && lockCovers(lock, object));

/**
 * The owners of a ReplicaSet's or a Pod's chain that its name and labels give away, without reading
 * them: a Deployment names its ReplicaSets "<deployment>-<pod-template-hash>", and a CronJob's Jobs
 * carry the CronJob's name in their owner reference. Enough to mark list rows; a change reads the
 * owners from the cluster.
 */
export const impliedOwners = (object: RawObject): { kind: string; name: string }[] => {
  const owners: { kind: string; name: string }[] = [];
  const references: RawObject[] = object?.metadata?.ownerReferences ?? [];
  const templateHash = object?.metadata?.labels?.["pod-template-hash"];

  for (const reference of references) {
    if (typeof reference?.kind !== "string" || typeof reference?.name !== "string") {
      continue;
    }

    owners.push({ kind: reference.kind, name: reference.name });

    if (reference.kind === "ReplicaSet" && templateHash && reference.name.endsWith(`-${templateHash}`)) {
      owners.push({ kind: "Deployment", name: reference.name.slice(0, -templateHash.length - 1) });
    }
  }

  return owners;
};
