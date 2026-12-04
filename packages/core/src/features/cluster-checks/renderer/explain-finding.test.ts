/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { explainFindingMessage } from "./explain-finding.injectable";

import type { Finding } from "../common/finding";

const finding: Finding = {
  checkId: "image-fixable-critical-vulnerabilities",
  severity: "critical",
  kind: "VulnerabilityReport",
  name: "replicaset-web-main",
  namespace: "shop",
  uid: "u",
  selfLink: "/x",
  message: "nginx:1.25: 3 critical vulnerabilities have a fix",
};

describe("the message that asks the AI to explain a finding", () => {
  it("sends the bounded detail of a finding and asks not to read whole reports", () => {
    const message = explainFindingMessage(
      { ...finding, detail: "Top fixable vulnerabilities:\n- CVE-1" },
      "Image",
      "Rebuild",
    );

    expect(message).toContain("Top fixable vulnerabilities:\n- CVE-1");
    expect(message).toContain("do not read whole scan reports");
    expect(message).not.toContain("its pods and their logs");
  });

  it("sends a finding without detail to look at the object", () => {
    expect(explainFindingMessage(finding, "Image", "Rebuild")).toContain("its pods and their logs");
  });
});
