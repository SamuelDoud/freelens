/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { formatKubeApiResource } from "../rbac";

import type { NamespaceListAccess } from "../cluster-types";
import type { KubeApiResourceDescriptor } from "../rbac";

/**
 * Whether the rules review of the cluster allows listing a resource in a namespace. What the
 * review does not say is allowed: a namespace it did not review, and a resource it did not know,
 * such as a CRD installed since. The cluster refuses what it must.
 *
 * @param access what the review found; `undefined` or empty when it was not made
 * @param knownResources the namespaced resources the review knew, formatted as in `resourcesToShow`
 */
export const createMayListByReview = (
  access: () => NamespaceListAccess | undefined,
  knownResources: () => Iterable<string>,
) => {
  let sets: { source: NamespaceListAccess; sets: Set<string>[]; known: Set<string> } | undefined;

  return (resource: KubeApiResourceDescriptor, namespace: string): boolean => {
    const reviewed = access();
    const index = reviewed?.byNamespace[namespace];

    if (!reviewed || index === undefined) {
      return true;
    }

    // The sets are read many times for a few reviews: index them once per review
    if (sets?.source !== reviewed) {
      sets = { source: reviewed, sets: reviewed.sets.map((set) => new Set(set)), known: new Set(knownResources()) };
    }

    const name = formatKubeApiResource(resource);

    return !sets.known.has(name) || (sets.sets[index]?.has(name) ?? true);
  };
};
