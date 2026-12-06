/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { parseCidr } from "./ip";
import { describeLabels, parseLabels } from "./selectors";

import type { Labels } from "./model";

/** One end of a connection as the user or the AI gives it, before the pod is read. */
export type EndpointSpec =
  | { readonly type: "pod"; readonly namespace: string; readonly name: string }
  | { readonly type: "labels"; readonly namespace: string; readonly labels: Labels }
  | { readonly type: "address"; readonly cidr: string };

/**
 * Reads `namespace/pod`, `namespace:app=web,tier=api` (a pod by its labels), `namespace` (any pod
 * of it, with no labels), or an address or range. Undefined when it is none of them.
 */
export const parseEndpointText = (text: string): EndpointSpec | undefined => {
  const value = text.trim();

  if (!value) return undefined;
  if (parseCidr(value)) return { type: "address", cidr: value };

  const colon = value.indexOf(":");

  if (colon > 0) {
    const labels = parseLabels(value.slice(colon + 1));

    return labels ? { type: "labels", namespace: value.slice(0, colon), labels } : undefined;
  }

  const [namespace, name, ...rest] = value.split("/");

  if (rest.length || !namespace) return undefined;

  return name ? { type: "pod", namespace, name } : { type: "labels", namespace, labels: {} };
};

export const formatEndpointSpec = (spec: EndpointSpec) => {
  switch (spec.type) {
    case "pod":
      return `${spec.namespace}/${spec.name}`;
    case "labels": {
      const labels = describeLabels(spec.labels).replace(/, /g, ",");

      return labels ? `${spec.namespace}:${labels}` : spec.namespace;
    }
    case "address":
      return spec.cidr;
  }
};
