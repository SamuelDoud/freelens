/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { formatKubeApiResource } from "../../common/rbac";

import type { AuthorizationV1Api, V1ResourceRule } from "@kubernetes/client-node";

import type { KubeApiResource } from "../../common/rbac";
import type { AccessReviewOptions, CanI } from "./create-can-i.injectable";

/** The namespaced resources the user may list, and watch, in all namespaces with one request */
export interface GlobalAccess {
  /** As `formatKubeApiResource` writes them */
  list: string[];
  watch: string[];
}

type GlobalVerb = keyof GlobalAccess;

const globalVerbs: GlobalVerb[] = ["list", "watch"];

/**
 * A namespace no object can be in, as its name is not a valid one. RBAC grants a request across
 * all namespaces only through ClusterRoleBindings, and the rules of a namespace without
 * RoleBindings are those of the ClusterRoleBindings alone. The API server refuses a review of no
 * namespace, so the review asks for this one.
 */
export const clusterScopeReviewNamespace = "freelens:all-namespaces";

/** How many access reviews are in flight at once, when each resource is asked about on its own */
export const globalAccessReviewConcurrency = 16;

/** Whether the rules let the user do `verb` on every object of the resource */
const allows = (rules: V1ResourceRule[], resource: KubeApiResource, verb: GlobalVerb) =>
  rules.some(
    ({ apiGroups = [], resources = [], resourceNames = [], verbs }) =>
      (verbs.includes("*") || verbs.includes(verb)) &&
      (apiGroups.includes("*") || apiGroups.includes(resource.group)) &&
      (resources.includes("*") || resources.includes(resource.apiName)) &&
      // A rule of named objects does not grant a list or a watch of all of them
      resourceNames.length === 0,
  );

export const globalAccessFromRules = (rules: V1ResourceRule[], resources: KubeApiResource[]): GlobalAccess => ({
  list: resources.filter((resource) => allows(rules, resource, "list")).map(formatKubeApiResource),
  watch: resources.filter((resource) => allows(rules, resource, "watch")).map(formatKubeApiResource),
});

/** Asks the API server about each resource and verb, a bounded number at a time */
export const globalAccessFromReviews = async (canI: CanI, resources: KubeApiResource[]): Promise<GlobalAccess> => {
  const questions = resources.flatMap((resource) => globalVerbs.map((verb) => ({ resource, verb })));
  const answers = new Array<boolean>(questions.length);
  let next = 0;

  const worker = async () => {
    while (next < questions.length) {
      const index = next++;
      const { resource, verb } = questions[index];

      // No namespace: the review is of the request across all namespaces
      answers[index] = await canI({ verb, group: resource.group, resource: resource.apiName });
    }
  };

  await Promise.all(Array.from({ length: Math.min(globalAccessReviewConcurrency, questions.length) }, worker));

  const allowed = (verb: GlobalVerb) =>
    questions.filter((question, index) => question.verb === verb && answers[index]).map(({ resource }) => resource);

  return {
    list: allowed("list").map(formatKubeApiResource),
    watch: allowed("watch").map(formatKubeApiResource),
  };
};

/**
 * Finds out which namespaced resources the user may list and watch in all namespaces, for a user
 * who may not do so with every resource. One rules review answers for all of them when the
 * cluster can tell its rules in full, as RBAC can; otherwise, as with an authorization webhook,
 * each resource and verb is reviewed on its own.
 */
export type RequestGlobalAccess = (resources: KubeApiResource[]) => Promise<GlobalAccess>;

export type CreateRequestGlobalAccess = (
  api: AuthorizationV1Api,
  canI: CanI,
  options?: AccessReviewOptions,
) => RequestGlobalAccess;

const createRequestGlobalAccessInjectable = getInjectable({
  id: "create-request-global-access",
  instantiate: (di): CreateRequestGlobalAccess => {
    const logger = di.inject(loggerInjectionToken);

    return (api, canI, { isCanceled } = {}) =>
      async (resources) => {
        const namespaced = resources.filter((resource) => resource.namespaced);

        if (namespaced.length === 0) {
          return { list: [], watch: [] };
        }

        try {
          const { status } = await api.createSelfSubjectRulesReview({
            body: {
              apiVersion: "authorization.k8s.io/v1",
              kind: "SelfSubjectRulesReview",
              spec: { namespace: clusterScopeReviewNamespace },
            },
          });

          if (status && !status.incomplete) {
            return globalAccessFromRules(status.resourceRules, namespaced);
          }

          logger.info(
            `[AUTHORIZATION-GLOBAL-REVIEW]: the cluster's rules are incomplete, reviewing each resource: ${status?.evaluationError}`,
          );
        } catch (error) {
          if (isCanceled?.()) {
            return { list: [], watch: [] };
          }

          logger.info(`[AUTHORIZATION-GLOBAL-REVIEW]: the rules review failed, reviewing each resource: ${error}`);
        }

        return globalAccessFromReviews(canI, namespaced);
      };
  },
});

export default createRequestGlobalAccessInjectable;
