/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { matchesKubeconfigServer, normalizeEndpoint } from "./endpoint";

describe("the identity check's endpoint match", () => {
  it("takes an EKS endpoint, with its scheme, as the kubeconfig's server", () => {
    const endpoint = "https://ABCDEF0123456789.gr7.us-west-2.eks.amazonaws.com";

    expect(matchesKubeconfigServer([endpoint], "https://abcdef0123456789.gr7.us-west-2.eks.amazonaws.com")).toBe(true);
    expect(matchesKubeconfigServer([endpoint], "https://abcdef0123456789.gr7.us-west-2.eks.amazonaws.com:443/")).toBe(
      true,
    );
  });

  it("takes a GKE endpoint, an address without a scheme, as the kubeconfig's server", () => {
    expect(matchesKubeconfigServer(["34.1.2.3"], "https://34.1.2.3")).toBe(true);
  });

  it("matches any of a cluster's endpoints, such as the private one the kubeconfig uses", () => {
    expect(matchesKubeconfigServer(["34.1.2.3", "10.0.0.2", undefined], "https://10.0.0.2")).toBe(true);
  });

  it("refuses another cluster, another port, or nothing", () => {
    expect(
      matchesKubeconfigServer(
        ["https://other.gr7.us-west-2.eks.amazonaws.com"],
        "https://mine.gr7.us-west-2.eks.amazonaws.com",
      ),
    ).toBe(false);
    expect(matchesKubeconfigServer(["34.1.2.3"], "https://34.1.2.3:6443")).toBe(false);
    expect(matchesKubeconfigServer([], "https://34.1.2.3")).toBe(false);
    expect(matchesKubeconfigServer(["34.1.2.3"], "")).toBe(false);
  });

  it("reduces an endpoint to its host and port", () => {
    expect(normalizeEndpoint("HTTPS://Example.COM.")).toBe("example.com:443");
    expect(normalizeEndpoint("http://example.com")).toBe("example.com:80");
    expect(normalizeEndpoint("  ")).toBeUndefined();
  });
});
