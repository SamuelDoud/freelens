/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { formatKubeApiResource } from "../../common/rbac";
import { isUnreviewed } from "./create-request-namespace-list-permissions.injectable";

import type { NamespaceListAccess } from "../../common/cluster-types";
import type { KubeApiResource } from "../../common/rbac";
import type { RequestNamespaceListPermissions } from "./create-request-namespace-list-permissions.injectable";

export const namespaceReviewConcurrency = 16;

export interface ResourcesToShow {
  /** The known resources that at least one of the namespaces lets the user list */
  resourcesToShow: string[];
  /** What each namespace lets them list; empty when the review stopped early, which says nothing of them */
  namespaceListAccess: NamespaceListAccess;
}

/**
 * The known resources that at least one of the namespaces lets the user list, and what each of them lets
 * the user list.
 *
 * Every namespace is reviewed, unless the user may list everything cluster-wide, or a namespace could not
 * be reviewed (an authorizer that answers every review incomplete, such as a webhook): then the first
 * review that covers every resource ends it, which spares one request, and one warning, per namespace. Workers pull
 * namespaces off a shared queue, so the number of reviews in flight stays bounded however many namespaces
 * there are. A review that failed allows everything, as the request does.
 */
export const getResourcesToShow = async (
  allowedNamespaces: string[],
  knownResources: KubeApiResource[],
  req: RequestNamespaceListPermissions,
  { everyResourceGlobally = false }: { everyResourceGlobally?: boolean } = {},
): Promise<ResourcesToShow> => {
  const namespaceListAccess: NamespaceListAccess = { sets: [], byNamespace: {} };

  if (!allowedNamespaces.length || !knownResources.length) {
    return { resourcesToShow: [], namespaceListAccess };
  }

  const names = knownResources.map(formatKubeApiResource);
  const covered = new Array<boolean>(knownResources.length).fill(false);
  const setIndexes = new Map<string, number>();
  let uncovered = knownResources.length;
  let nextNamespace = 0;
  let sawUnreviewed = false;

  const review = async () => {
    const namespace = allowedNamespaces[nextNamespace++];
    const canList = await req(namespace);
    const allowed: string[] = [];

    sawUnreviewed ||= isUnreviewed(canList);

    for (let i = 0; i < knownResources.length; i += 1) {
      const resource = knownResources[i];

      if (!canList(resource)) {
        continue;
      }

      if (!covered[i]) {
        covered[i] = true;
        uncovered -= 1;
      }

      if (resource.namespaced) {
        allowed.push(names[i]);
      }
    }

    const key = allowed.join("\n");
    let index = setIndexes.get(key);

    if (index === undefined) {
      index = namespaceListAccess.sets.push(allowed) - 1;
      setIndexes.set(key, index);
    }

    namespaceListAccess.byNamespace[namespace] = index;
  };
  const canStop = () => (everyResourceGlobally || sawUnreviewed) && uncovered === 0;
  const worker = async () => {
    while (!canStop() && nextNamespace < allowedNamespaces.length) {
      await review();
    }
  };

  // The first review runs alone: when it covers everything, nothing else is asked.
  await review();

  await Promise.all(Array.from({ length: Math.min(namespaceReviewConcurrency, allowedNamespaces.length) }, worker));

  return {
    resourcesToShow: knownResources.filter((_, i) => covered[i]).map(formatKubeApiResource),
    // Namespaces left unreviewed are not known to refuse anything
    namespaceListAccess: nextNamespace < allowedNamespaces.length ? { sets: [], byNamespace: {} } : namespaceListAccess,
  };
};
