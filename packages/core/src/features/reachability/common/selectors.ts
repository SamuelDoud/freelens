/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { matchesSelector } from "../../cluster-checks/common/label-selector";

import type { LabelSelector } from "../../cluster-checks/common/label-selector";
import type { Labels } from "./model";

export type { LabelSelector };

export const isEmptySelector = (selector: LabelSelector | undefined) =>
  !selector || (Object.keys(selector.matchLabels ?? {}).length === 0 && (selector.matchExpressions ?? []).length === 0);

/** Whether labels match a Kubernetes label selector; an empty one matches every set of labels. */
export const labelsMatch = (selector: LabelSelector, labels: Labels) => matchesSelector(selector, labels);

/** A selector in the words of `kubectl get -l`: `app=web, tier in (a, b), !canary`. */
export const describeSelector = (selector: LabelSelector | undefined) => {
  const parts = [
    ...Object.entries(selector?.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`),
    ...(selector?.matchExpressions ?? []).map(({ key, operator, values = [] }) => {
      switch (operator) {
        case "In":
          return values.length === 1 ? `${key}=${values[0]}` : `${key} in (${values.join(", ")})`;
        case "NotIn":
          return values.length === 1 ? `${key}!=${values[0]}` : `${key} notin (${values.join(", ")})`;
        case "Exists":
          return key;
        case "DoesNotExist":
          return `!${key}`;
        default:
          return `${key} ${operator} (${values.join(", ")})`;
      }
    }),
  ];

  return parts.join(", ");
};

/** Labels as `app=web, tier=api`. */
export const describeLabels = (labels: Labels) =>
  Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");

/** Parses `app=web, tier=api` (commas or spaces between pairs) into labels; undefined when it does not parse. */
export const parseLabels = (text: string): Record<string, string> | undefined => {
  const labels: Record<string, string> = {};

  for (const part of text.split(/[,\s]+/).filter(Boolean)) {
    const match = /^([^=\s]+)=([^=\s]*)$/.exec(part);

    if (!match) return undefined;
    labels[match[1]] = match[2];
  }

  return labels;
};

/** A selector as the `labelSelector` of a list; undefined for one a list cannot take. */
export const selectorQuery = (selector: LabelSelector): string | undefined => {
  const parts = Object.entries(selector.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`);

  for (const { key, operator, values = [] } of selector.matchExpressions ?? []) {
    switch (operator) {
      case "In":
        parts.push(`${key} in (${values.join(",")})`);
        break;
      case "NotIn":
        parts.push(`${key} notin (${values.join(",")})`);
        break;
      case "Exists":
        parts.push(key);
        break;
      case "DoesNotExist":
        parts.push(`!${key}`);
        break;
      default:
        return undefined;
    }
  }

  return parts.join(",");
};
