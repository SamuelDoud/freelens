/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeService } from "../analyze";
import { describeReportForAi, maxToolText } from "../describe-for-ai";
import { contextOf, node, now, pod, service } from "./fixtures";

import type { CloudLbState } from "../cloud";

const fixtures = join(import.meta.dirname, "..", "..", "main", "__fixtures__");

/** Every id a recorded cloud response carries that must never reach a model. */
const secretIds = () => {
  const text = [
    "elbv2-describe-target-groups.xml",
    "elbv2-describe-load-balancers.xml",
    "elb-describe-instance-health.xml",
    "gcp-get-health.json",
  ]
    .map((name) => readFileSync(join(fixtures, name), "utf8"))
    .join("\n");

  return [
    ...new Set([
      ...(text.match(/arn:[^<"\s]+/g) ?? []),
      ...(text.match(/\bi-[0-9a-f]{17}\b/g) ?? []),
      "111122223333",
      "example-project",
    ]),
  ];
};

describe("the AI tool's text", () => {
  it("names pods and nodes, never an ARN, an account, a project or an instance id", () => {
    const cloud: CloudLbState = {
      state: "ready",
      result: {
        cloud: "aws",
        loadBalancers: [
          {
            name: "k8s-app-web-0a1b2c3d4e",
            type: "Network Load Balancer",
            state: "active",
            stateReason: "arn:aws:iam::111122223333:role/x failed",
          },
        ],
        groups: [
          {
            label: "port 80",
            targetType: "instance",
            targets: [
              { id: "i-0aaaaaaaaaaaaaaaa", state: "unhealthy", reason: "Target.Timeout" },
              { id: "i-0bbbbbbbbbbbbbbbb", state: "unhealthy", description: "Instance i-0bbbbbbbbbbbbbbbb failed" },
              { id: "i-0cccccccccccccccc", state: "healthy" },
            ],
          },
        ],
        notes: [],
        readAt: now,
      },
    };
    const nodes = [
      node("ip-a", { providerID: "aws:///us-west-2a/i-0aaaaaaaaaaaaaaaa" }),
      node("ip-b", { providerID: "aws:///us-west-2b/i-0bbbbbbbbbbbbbbbb" }),
    ];
    const report = analyzeService(
      service("app", "web", { hostname: "k8s-app-web-0a1b2c3d4e-0123456789abcdef.elb.us-west-2.amazonaws.com" }),
      contextOf({ nodes, pods: [pod("app", "web-1", { labels: { app: "web" }, node: "ip-a" })], cloud: "aws" }),
      { cloud },
    );
    const text = describeReportForAi(report);

    expect(text).toMatch(/^Service app\/web: WARNING: Degraded: 2 of 3 targets unhealthy/);
    expect(text).toContain("node ip-a: unhealthy (Target.Timeout: the health checks timed out)");
    expect(text).toContain("1 target is not a pod or a node Freelens knows of this cluster.");

    for (const id of [...secretIds(), "i-0aaaaaaaaaaaaaaaa", "i-0bbbbbbbbbbbbbbbb", "i-0cccccccccccccccc"]) {
      expect(text).not.toContain(id);
    }
  });

  it("is bounded", () => {
    const report = analyzeService(service("app", "web", { ip: "203.0.113.10" }), contextOf(), {
      events: Array.from({ length: 50 }, (_, index) => ({
        type: "Warning",
        reason: "Failed",
        message: "x".repeat(300),
        ageMs: index * 1000,
      })),
    });
    const long = { ...report, rows: Array.from({ length: 100 }, () => report.rows).flat() };

    expect(describeReportForAi(long).length).toBeLessThanOrEqual(maxToolText + 40);
  });
});
