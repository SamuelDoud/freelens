/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { cloudOperations, costOfUnits, findAwsSdkOperation, findHttpOperation } from "./operations";

/**
 * Operations whose name does not start with a read verb, and why each only reads: it starts a
 * query of logs, stops a query Freelens started, or hands out credentials as the cloud's CLI does.
 */
const readsByNature = new Set([
  "logs:StartQuery",
  "logs:StopQuery",
  "sts:AssumeRole",
  "sts:AssumeRoleWithWebIdentity",
  "sso-oidc:CreateToken",
  "signin:CreateOAuth2Token",
  "monitoring.prometheus.query",
  "Microsoft.ContainerService/managedClusters/read",
  "Microsoft.Insights/metrics/read",
]);

const readVerb = /^(Describe|List|Get|get|list|fetch|Query)/;

describe("the read-only allowlist of cloud operations", () => {
  it("has nothing but reads", () => {
    for (const operation of cloudOperations) {
      const name = operation.id.split(/[:.]/).pop() ?? "";

      expect(readVerb.test(name) || readsByNature.has(operation.id), operation.id).toBe(true);
      expect(operation.id, operation.id).not.toMatch(
        /Create(?!Token|OAuth2Token)|Update|Delete|Put|(?<!Describe)Tag|Associate|Refresh/,
      );
    }
  });

  it("names each operation once, each with a purpose, a reason and a cadence", () => {
    expect(new Set(cloudOperations.map(({ id }) => id)).size).toBe(cloudOperations.length);

    for (const operation of cloudOperations) {
      expect(operation.purposes.length, operation.id).toBeGreaterThan(0);
      expect(operation.for, operation.id).not.toBe("");
      expect(operation.when, operation.id).not.toBe("");
    }
  });

  it("never lets EKS's insight refresh through, which is a write", () => {
    expect(findAwsSdkOperation("EKSClient", "StartInsightsRefreshCommand")).toBeUndefined();
    expect(findAwsSdkOperation("EKSClient", "UpdateClusterConfigCommand")).toBeUndefined();
    expect(findAwsSdkOperation("EKSClient", "DescribeClusterCommand")?.id).toBe("eks:DescribeCluster");
  });

  it("knows a REST call only by its method, host and path, over HTTPS", () => {
    const get = "https://container.googleapis.com/v1/projects/p-1/locations/us-central1/clusters/prod";

    expect(findHttpOperation("GET", get)?.id).toBe("container.clusters.get");
    expect(findHttpOperation("GET", `${get}:fetchClusterUpgradeInfo`)?.id).toBe(
      "container.clusters.fetchClusterUpgradeInfo",
    );
    expect(findHttpOperation("GET", `${get}/nodePools`)?.id).toBe("container.nodePools.list");
    expect(findHttpOperation("PUT", get)).toBeUndefined();
    expect(findHttpOperation("POST", `${get}:setMasterAuth`)).toBeUndefined();
    expect(findHttpOperation("GET", get.replace("https:", "http:"))).toBeUndefined();
    expect(
      findHttpOperation("GET", "https://container.googleapis.com.evil.example/v1/projects/p/locations/l/clusters/c"),
    ).toBeUndefined();
    expect(findHttpOperation("GET", "not a url")).toBeUndefined();
  });

  it("prices billed operations per unit, and free ones at nothing", () => {
    const getMetricData = cloudOperations.find(({ id }) => id === "cloudwatch:GetMetricData");
    const describe = cloudOperations.find(({ id }) => id === "eks:DescribeCluster");

    expect(costOfUnits(getMetricData!, 35)).toBeCloseTo(0.00035, 10);
    expect(costOfUnits(describe!, 35)).toBe(0);
  });
});
