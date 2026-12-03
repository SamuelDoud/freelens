/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export interface ClusterChecksPreferences {
  /**
   * Whether the checks run while a cluster is open, not only while the Checks page is: then the
   * sidebar, the lists, the details and the catalog show what they find.
   */
  readonly background: boolean;
  /** The ids of the checks the user turned off. */
  readonly disabled: readonly string[];
  /** The findings the user cleared, by `findingKey`, with when, as epoch milliseconds. */
  readonly cleared: Readonly<Record<string, number>>;
}

export const defaultClusterChecksPreferences: ClusterChecksPreferences = {
  background: true,
  disabled: [],
  cleared: {},
};

/** How long a cleared finding is remembered: one that has not come back by then is gone for good. */
export const clearedForMs = 90 * 24 * 60 * 60 * 1000;

export const readClusterChecksPreferences = (value: unknown): ClusterChecksPreferences => {
  const stored = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

  return {
    background: typeof stored.background === "boolean" ? stored.background : defaultClusterChecksPreferences.background,
    disabled: Array.isArray(stored.disabled)
      ? stored.disabled.filter((id): id is string => typeof id === "string")
      : [],
    cleared: readCleared(stored.cleared, Date.now()),
  };
};

const readCleared = (value: unknown, now: number): Record<string, number> => {
  if (typeof value !== "object" || value === null) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number" && now - entry[1] < clearedForMs,
    ),
  );
};
