/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * The optional visualizations, each off until the user turns it on: while off, one costs nothing
 * beyond its sidebar entry, and the AI tools that read it are not offered.
 */
export interface VisualizationPreferences {
  /** Network → Traffic map: the Gateway API graph, with the Ingresses beside it. */
  readonly trafficMap: boolean;
  /** Network → Reachability: what the NetworkPolicies let through, pod to pod. */
  readonly reachability: boolean;
}

export type Visualization = keyof VisualizationPreferences;

export const defaultVisualizationPreferences: VisualizationPreferences = {
  trafficMap: false,
  reachability: false,
};

export const readVisualizationPreferences = (value: unknown): VisualizationPreferences => {
  const stored = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

  return {
    trafficMap: stored.trafficMap === true,
    reachability: stored.reachability === true,
  };
};

const visualizations = Object.keys(defaultVisualizationPreferences) as Visualization[];

/** The visualizations that are on: their AI tools are offered. */
export const visualizationsOn = (value: VisualizationPreferences | undefined): ReadonlySet<Visualization> =>
  new Set(visualizations.filter((name) => (value ?? defaultVisualizationPreferences)[name]));

/** What is stored: only the visualizations that are on, and nothing while all are off, so a profile that never used one is unchanged. */
export const storeVisualizationPreferences = (
  value: VisualizationPreferences,
): Partial<VisualizationPreferences> | undefined => {
  const on = [...visualizationsOn(value)];

  return on.length ? Object.fromEntries(on.map((name) => [name, true])) : undefined;
};
