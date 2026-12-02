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
}

export const defaultClusterChecksPreferences: ClusterChecksPreferences = { background: true, disabled: [] };

export const readClusterChecksPreferences = (value: unknown): ClusterChecksPreferences => {
  const stored = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

  return {
    background: typeof stored.background === "boolean" ? stored.background : defaultClusterChecksPreferences.background,
    disabled: Array.isArray(stored.disabled)
      ? stored.disabled.filter((id): id is string => typeof id === "string")
      : [],
  };
};
