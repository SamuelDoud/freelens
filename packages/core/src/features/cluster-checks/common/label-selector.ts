/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export interface LabelSelectorRequirement {
  key: string;
  operator: string;
  values?: string[];
}

export interface LabelSelector {
  matchLabels?: Partial<Record<string, string>>;
  matchExpressions?: LabelSelectorRequirement[];
}

/**
 * Whether labels match a Kubernetes label selector. An empty selector matches everything, as in
 * Kubernetes; a missing one (undefined) is up to the caller.
 */
export const matchesSelector = (selector: LabelSelector, labels: Partial<Record<string, string>> = {}): boolean => {
  for (const [key, value] of Object.entries(selector.matchLabels ?? {})) {
    if (labels[key] !== value) {
      return false;
    }
  }

  for (const { key, operator, values = [] } of selector.matchExpressions ?? []) {
    const value = labels[key];

    switch (operator) {
      case "In":
        if (value === undefined || !values.includes(value)) return false;
        break;
      case "NotIn":
        if (value !== undefined && values.includes(value)) return false;
        break;
      case "Exists":
        if (value === undefined) return false;
        break;
      case "DoesNotExist":
        if (value !== undefined) return false;
        break;
      default:
        // An operator Kubernetes does not define matches nothing, as the API server would refuse it.
        return false;
    }
  }

  return true;
};

/** A Service's selector, a plain map, as a label selector. */
export const fromMatchLabels = (matchLabels: Partial<Record<string, string>>): LabelSelector => ({ matchLabels });
