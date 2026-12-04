/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * What a cluster frame already knows of its cluster's shape, from the lists it keeps anyway: the
 * names of the namespaces and the kinds the cluster serves. Cheap to take, and what a generated
 * skill is compared against to tell that it may be out of date.
 */
export interface ClusterFingerprint {
  readonly namespaces: readonly string[];
  /** As `Kind.group`, `Kind` for the core group. */
  readonly kinds: readonly string[];
}

/** A fingerprint keeps at most this many namespaces: drift on the largest clusters still shows. */
export const maxFingerprintNamespaces = 20_000;

const sample = (names: readonly string[]) =>
  names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** How the cluster changed since the baseline, in a line, or undefined when it did not. */
export function describeDrift(baseline: ClusterFingerprint, current: ClusterFingerprint): string | undefined {
  const before = new Set(baseline.namespaces);
  const now = new Set(current.namespaces);
  const kindsBefore = new Set(baseline.kinds);
  const added = current.namespaces.filter((name) => !before.has(name));
  const removed = baseline.namespaces.filter((name) => !now.has(name));
  const newKinds = current.kinds.filter((kind) => !kindsBefore.has(kind));
  const parts = [
    ...(added.length ? [`${plural(added.length, "new namespace", "new namespaces")} (${sample(added)})`] : []),
    ...(removed.length ? [`${plural(removed.length, "namespace", "namespaces")} gone (${sample(removed)})`] : []),
    ...(newKinds.length ? [`${plural(newKinds.length, "new kind", "new kinds")} (${sample(newKinds)})`] : []),
  ];

  return parts.length > 0 ? parts.join("; ") : undefined;
}
