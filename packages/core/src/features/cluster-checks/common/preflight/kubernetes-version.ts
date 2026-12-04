/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** A Kubernetes version reduced to what upgrades are planned by: its minor. */
export interface MinorVersion {
  readonly major: number;
  readonly minor: number;
}

/** Reads "v1.29.4", "1.29", "v1.29.4-eks-abc" or "v1.29.4+k3s1"; undefined when it is none of these. */
export const parseMinorVersion = (text: string | undefined): MinorVersion | undefined => {
  const match = /^v?(\d+)\.(\d+)/.exec((text ?? "").trim());

  return match ? { major: Number(match[1]), minor: Number(match[2]) } : undefined;
};

export const formatMinorVersion = ({ major, minor }: MinorVersion) => `${major}.${minor}`;

/** How many minors `later` is ahead of `earlier`; negative when it is behind. */
export const minorsBetween = (earlier: MinorVersion, later: MinorVersion): number =>
  (later.major - earlier.major) * 1000 + (later.minor - earlier.minor);

export const isAtLeast = (version: MinorVersion, other: MinorVersion): boolean => minorsBetween(other, version) >= 0;

/** The minor after this one, which is what an upgrade goes to. */
export const nextMinor = ({ major, minor }: MinorVersion): MinorVersion => ({ major, minor: minor + 1 });
