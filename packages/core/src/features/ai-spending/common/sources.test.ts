/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { classifyClaudeAuth, classifyCodexLogin, classifyEndpoint, isPrivateHost } from "./sources";

describe("classifying the sources", () => {
  it("takes a Claude Code signed in with claude.ai as a subscription, with its plan", () => {
    // As `claude auth status --json` prints it for an account on a plan.
    expect(
      classifyClaudeAuth({
        loggedIn: true,
        authMethod: "claude.ai",
        apiProvider: "firstParty",
        subscriptionType: "max",
        planTier: "max_5x",
      }),
    ).toEqual({ kind: "subscription", plan: "max_5x", detail: "signed in with claude.ai (max_5x)" });
  });

  it("takes an API key or a cloud provider as pay per use, and a signed-out CLI as unknown", () => {
    expect(classifyClaudeAuth({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" })).toMatchObject({
      kind: "pay-per-use",
    });
    expect(classifyClaudeAuth({ loggedIn: true, apiProvider: "bedrock" })).toEqual({
      kind: "pay-per-use",
      detail: "billed through bedrock",
    });
    expect(classifyClaudeAuth({ loggedIn: false })).toBeUndefined();
    expect(classifyClaudeAuth("not json")).toBeUndefined();
  });

  it("reads how Codex is signed in", () => {
    expect(classifyCodexLogin("Logged in using ChatGPT\n")).toEqual({
      kind: "subscription",
      detail: "signed in with ChatGPT",
    });
    expect(classifyCodexLogin("Logged in using an API key - sk-proj-***abcd\n")).toEqual({
      kind: "pay-per-use",
      detail: "signed in with an API key",
    });
    expect(classifyCodexLogin("Not logged in\n")).toBeUndefined();
  });

  it("takes a Service in the cluster or a private address as local, any other URL as a hosted API", () => {
    expect(classifyEndpoint({ kind: "service", namespace: "llm", service: "model", port: "8000" })?.kind).toBe("local");
    expect(classifyEndpoint({ kind: "url", url: "http://127.0.0.1:8080" })?.kind).toBe("local");
    expect(classifyEndpoint({ kind: "url", url: "http://gpu-box:8000/v1" })?.kind).toBe("local");
    expect(classifyEndpoint({ kind: "url", url: "192.168.1.20:11434" })?.kind).toBe("local");
    expect(classifyEndpoint({ kind: "url", url: "https://api.example.com/v1" })).toEqual({
      kind: "pay-per-use",
      detail: "a hosted API at api.example.com",
    });
    expect(classifyEndpoint({ kind: "none" })).toBeUndefined();
  });

  it("knows the private address ranges", () => {
    for (const host of ["localhost", "10.1.2.3", "172.20.0.1", "[::1]", "fd12:3456::1", "llm.svc", "box.home.arpa"]) {
      expect(isPrivateHost(host)).toBe(true);
    }

    for (const host of ["8.8.8.8", "172.32.0.1", "api.openai.com", "2001:db8::1"]) {
      expect(isPrivateHost(host)).toBe(false);
    }
  });
});
