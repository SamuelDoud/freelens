/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { ReportRedactor } from "./redact-report";

const identifiers = {
  clusterNames: ["acme-prod", "kubernetes-admin@acme-prod", "9f2c1d0e8b7a", "ab"],
  paths: ["/home/sam/.kube/config-acme"],
  homeDirectory: "/home/sam",
  userName: "sam",
};

describe("ReportRedactor", () => {
  it("takes the names of clusters, hosts and addresses out of collected text, with stable placeholders", () => {
    const redactor = new ReportRedactor(identifiers, true);
    const first = redactor.collected(
      "[CLUSTER]: acme-prod (9f2c1d0e8b7a) from /home/sam/.kube/config-acme at https://api.acme.example:6443/version via 10.1.2.3",
    );
    const second = redactor.collected("connecting acme-prod again; dial tcp 10.1.2.3:6443 and [fd00::1:2]");

    expect(first).toBe(
      "[CLUSTER]: <cluster-1> (<cluster-2>) from <kubeconfig-1> at https://<host-1>:6443/version via <ip-1>",
    );
    expect(second).toContain("connecting <cluster-1> again; dial tcp <ip-1>:6443");
    expect(second).not.toContain("fd00::1:2");
    expect(redactor.identifiers).toBeGreaterThanOrEqual(7);
  });

  it("keeps loopback, public software names, stack frames, files and times", () => {
    const redactor = new ReportRedactor(identifiers, true);
    const text =
      "at Object.start (main.js:10:5) 14:03:10.112 https://127.0.0.1:9191/api networking.k8s.io/v1 abc.renderer.freelens.app lens.log";

    expect(redactor.collected(text)).toBe(text);
  });

  it("replaces the home directory and the user name, and leaves names too short to be safe", () => {
    const redactor = new ReportRedactor(identifiers, true);

    expect(redactor.collected("/home/sam/Downloads by sam, ab stays")).toBe("~/Downloads by <user>, ab stays");
  });

  it("keeps identifiers when the user chose to, but never secrets or emails", () => {
    const redactor = new ReportRedactor(identifiers, false);
    const result = redactor.collected("acme-prod token: abcdef123456789012345678 by jane.doe@acme.example");

    expect(result).toBe("acme-prod token: [redacted] by <email>");
    expect(redactor.secrets).toBe(1);
  });

  it("redacts the data of a Secret logged as JSON", () => {
    const redactor = new ReportRedactor(identifiers, true);
    const result = redactor.collected('{"kind":"Secret","data":{"password":"aHVudGVyMg=="},"metadata":{"name":"x"}}');

    expect(result).toBe('{"kind":"Secret","data":"[redacted]","metadata":{"name":"x"}}');
  });

  it("leaves what the user typed alone but for secrets", () => {
    const redactor = new ReportRedactor(identifiers, true);

    expect(redactor.typed("acme-prod broke, mail me at jane@acme.example, Bearer eyJabc.def.ghi")).toBe(
      "acme-prod broke, mail me at jane@acme.example, Bearer [redacted]",
    );
  });
});
