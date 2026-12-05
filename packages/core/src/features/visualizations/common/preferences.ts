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
}

export const defaultVisualizationPreferences: VisualizationPreferences = {
  trafficMap: false,
};

export const readVisualizationPreferences = (value: unknown): VisualizationPreferences => {
  const stored = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

  return {
    trafficMap: stored.trafficMap === true,
  };
};

/** What is stored: nothing while every visualization is off, so a profile that never used one is unchanged. */
export const storeVisualizationPreferences = (value: VisualizationPreferences): VisualizationPreferences | undefined =>
  value.trafficMap ? { trafficMap: true } : undefined;
