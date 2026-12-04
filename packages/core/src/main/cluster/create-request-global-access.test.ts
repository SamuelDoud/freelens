/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import createRequestGlobalAccessInjectable, {
  clusterScopeReviewNamespace,
  globalAccessReviewConcurrency,
} from "./create-request-global-access.injectable";

import type { AuthorizationV1Api, V1ResourceAttributes, V1ResourceRule } from "@kubernetes/client-node";

import type { KubeApiResource } from "../../common/rbac";
import type { CreateRequestGlobalAccess } from "./create-request-global-access.injectable";

const resource = (apiName: string, group = "", namespaced = true): KubeApiResource => ({
  apiName,
  group,
  kind: apiName,
  version: "v1",
  namespaced,
});

const pods = resource("pods");
const secrets = resource("secrets");
const deployments = resource("deployments", "apps");
const widgets = resource("widgets", "example.com");
const nodes = resource("nodes", "", false);

// What the built-in `view` ClusterRole grants, in short: no Secrets
const viewRules: V1ResourceRule[] = [
  { apiGroups: [""], resources: ["pods", "configmaps"], verbs: ["get", "list", "watch"] },
  { apiGroups: ["apps"], resources: ["deployments"], verbs: ["get", "list", "watch"] },
];

describe("create-request-global-access", () => {
  let createRequestGlobalAccess: CreateRequestGlobalAccess;
  let createSelfSubjectRulesReview: ReturnType<typeof vi.fn>;
  let canI: ReturnType<typeof vi.fn<(attributes: V1ResourceAttributes) => Promise<boolean>>>;
  let api: AuthorizationV1Api;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(loggerInjectionToken, () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) as any);
    createRequestGlobalAccess = di.inject(createRequestGlobalAccessInjectable);
    createSelfSubjectRulesReview = vi.fn();
    canI = vi.fn(async () => false);
    api = { createSelfSubjectRulesReview } as unknown as AuthorizationV1Api;
  });

  const answerRules = (resourceRules: V1ResourceRule[], incomplete = false) =>
    createSelfSubjectRulesReview.mockResolvedValue({ status: { resourceRules, nonResourceRules: [], incomplete } });

  describe("when the cluster tells its rules in full", () => {
    it("asks for the rules of a namespace no binding can be in, once", async () => {
      answerRules(viewRules);

      await createRequestGlobalAccess(api, canI)([pods, deployments]);

      expect(createSelfSubjectRulesReview).toHaveBeenCalledTimes(1);
      expect(createSelfSubjectRulesReview.mock.calls[0][0].body.spec).toEqual({
        namespace: clusterScopeReviewNamespace,
      });
      expect(canI).not.toHaveBeenCalled();
    });

    it("allows the resources the rules grant, and not the others", async () => {
      answerRules(viewRules);

      expect(await createRequestGlobalAccess(api, canI)([pods, secrets, deployments, widgets])).toEqual({
        list: ["pods", "apps/deployments"],
        watch: ["pods", "apps/deployments"],
      });
    });

    it("tells list and watch apart", async () => {
      answerRules([{ apiGroups: [""], resources: ["pods"], verbs: ["list"] }]);

      expect(await createRequestGlobalAccess(api, canI)([pods])).toEqual({ list: ["pods"], watch: [] });
    });

    it("follows wildcards of groups, resources and verbs", async () => {
      answerRules([
        { apiGroups: ["*"], resources: ["widgets"], verbs: ["list"] },
        { apiGroups: [""], resources: ["*"], verbs: ["watch"] },
        { apiGroups: ["apps"], resources: ["deployments"], verbs: ["*"] },
      ]);

      expect(await createRequestGlobalAccess(api, canI)([pods, deployments, widgets])).toEqual({
        list: ["apps/deployments", "example.com/widgets"],
        watch: ["pods", "apps/deployments"],
      });
    });

    it("does not count a rule of named objects, which does not grant a list of all of them", async () => {
      answerRules([{ apiGroups: [""], resources: ["pods"], resourceNames: ["one-pod"], verbs: ["list", "watch"] }]);

      expect(await createRequestGlobalAccess(api, canI)([pods])).toEqual({ list: [], watch: [] });
    });

    it("leaves out the resources that are not namespaced, and asks nothing without namespaced ones", async () => {
      answerRules([{ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }]);

      expect(await createRequestGlobalAccess(api, canI)([pods, nodes])).toEqual({ list: ["pods"], watch: ["pods"] });

      createSelfSubjectRulesReview.mockClear();

      expect(await createRequestGlobalAccess(api, canI)([nodes])).toEqual({ list: [], watch: [] });
      expect(createSelfSubjectRulesReview).not.toHaveBeenCalled();
    });
  });

  describe("when the cluster cannot tell its rules in full", () => {
    const allowedByWebhook = new Set(["list pods", "watch pods", "list deployments"]);

    beforeEach(() => {
      canI.mockImplementation(async ({ verb, resource }) => allowedByWebhook.has(`${verb} ${resource}`));
    });

    it.each([
      ["the rules are incomplete", () => answerRules(viewRules, true)],
      ["the rules review fails", () => createSelfSubjectRulesReview.mockRejectedValue(new Error("some-error"))],
    ])("reviews each resource and verb across all namespaces when %s", async (_, answer) => {
      answer();

      expect(await createRequestGlobalAccess(api, canI)([pods, deployments, secrets, nodes])).toEqual({
        list: ["pods", "apps/deployments"],
        watch: ["pods"],
      });
      expect(canI).toHaveBeenCalledTimes(6);
      expect(canI).toHaveBeenCalledWith({ verb: "list", group: "apps", resource: "deployments" });
      expect(canI.mock.calls.every(([attributes]) => attributes.namespace === undefined)).toBe(true);
    });

    it("keeps a bounded number of reviews in flight", async () => {
      createSelfSubjectRulesReview.mockRejectedValue(new Error("some-error"));

      let inFlight = 0;
      let mostInFlight = 0;

      canI.mockImplementation(async () => {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;

        return true;
      });

      const many = Array.from({ length: 50 }, (_, index) => resource(`kind-${index}`, "example.com"));
      const access = await createRequestGlobalAccess(api, canI)(many);

      expect(access.list).toHaveLength(50);
      expect(access.watch).toHaveLength(50);
      expect(canI).toHaveBeenCalledTimes(100);
      expect(mostInFlight).toBe(globalAccessReviewConcurrency);
    });

    it("asks nothing more once the review was canceled", async () => {
      createSelfSubjectRulesReview.mockRejectedValue(new Error("the proxy stopped"));

      expect(await createRequestGlobalAccess(api, canI, { isCanceled: () => true })([pods])).toEqual({
        list: [],
        watch: [],
      });
      expect(canI).not.toHaveBeenCalled();
    });
  });
});
