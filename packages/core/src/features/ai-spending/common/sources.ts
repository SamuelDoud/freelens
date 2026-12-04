/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { AiOpenAiEndpoint } from "../../ai-chat/common/preferences";
import type { AiProviderId } from "../../ai-chat/common/providers";

/**
 * How a model source is paid for, which decides how its spending is limited:
 * - `pay-per-use`: an API key billed per token, limited in money per month;
 * - `subscription`: a CLI signed in to a plan with usage windows, limited to a share of each window;
 * - `local`: a model on this computer or the user's own network, unlimited unless capped per hour.
 */
export type AiSourceKind = "pay-per-use" | "subscription" | "local";

export const aiSourceKinds: readonly AiSourceKind[] = ["pay-per-use", "subscription", "local"];

export const aiSourceKindLabels: Record<AiSourceKind, string> = {
  "pay-per-use": "Pay per use",
  subscription: "Subscription",
  local: "Local",
};

export const isAiSourceKind = (value: unknown): value is AiSourceKind =>
  typeof value === "string" && (aiSourceKinds as readonly string[]).includes(value);

/** A source is one of the chat's backends: the CLIs as signed in, and the OpenAI-compatible server. */
export type AiSourceId = AiProviderId;

/** What Freelens found out about how a source is paid for, and how. */
export interface AiBillingHint {
  readonly kind: AiSourceKind;
  /** The plan, when the tool names it: "max_5x", "pro". */
  readonly plan?: string;
  /** How it was found, for the user: "signed in with claude.ai (max)". */
  readonly detail: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * From `claude auth status --json`: `authMethod` is "claude.ai" for a sign-in to a plan, which
 * also reports `subscriptionType` and `planTier`; an API key, or a cloud provider's account
 * (`apiProvider` "bedrock", "vertex", ...), is billed per use.
 */
export function classifyClaudeAuth(status: unknown): AiBillingHint | undefined {
  if (!isRecord(status) || status.loggedIn === false) {
    return undefined;
  }

  const plan = [status.planTier, status.subscriptionType].find(
    (value): value is string => typeof value === "string" && value !== "",
  );
  const provider = typeof status.apiProvider === "string" ? status.apiProvider : "firstParty";

  if (provider !== "firstParty") {
    return { kind: "pay-per-use", detail: `billed through ${provider}` };
  }

  if (status.authMethod === "claude.ai" || (typeof status.subscriptionType === "string" && status.subscriptionType)) {
    return { kind: "subscription", plan, detail: `signed in with claude.ai${plan ? ` (${plan})` : ""}` };
  }

  if (typeof status.authMethod === "string") {
    return { kind: "pay-per-use", detail: `signed in with ${status.authMethod}` };
  }

  return undefined;
}

/** From `codex login status`: "Logged in using ChatGPT" is a plan; an API key or access token is billed per use. */
export function classifyCodexLogin(output: string): AiBillingHint | undefined {
  const line = output
    .split(/\r?\n/)
    .find((each) => /logged in using/i.test(each))
    ?.trim();

  if (!line || /not logged in/i.test(output)) {
    return undefined;
  }

  return /chatgpt/i.test(line)
    ? { kind: "subscription", detail: "signed in with ChatGPT" }
    : {
        kind: "pay-per-use",
        detail: line.replace(/^logged in using\s*/i, "signed in with ").replace(/\s+-\s+\S+$/, ""),
      };
}

/** Muse signs in to Meta's service, which gives it a plan with an allowance. */
export const museBillingHint: AiBillingHint = { kind: "subscription", detail: "signed in to Muse" };

const privateIpv4 = (address: string) => {
  const parts = address.split(".").map(Number);

  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  const [a, b] = parts;

  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
};

const localSuffixes = [".local", ".internal", ".lan", ".home.arpa", ".svc", ".cluster.local", ".localhost"];

/** Whether a host name is this computer or the user's own network: an address that the internet does not route. */
export function isPrivateHost(host: string): boolean {
  const name = host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

  if (name === "localhost" || name === "::1" || privateIpv4(name)) {
    return true;
  }

  if (/^f[cd][0-9a-f]{2}:/.test(name) || /^fe80:/.test(name)) {
    return true;
  }

  // A name without a dot is resolved on the local network only.
  return !name.includes(".") && !name.includes(":") ? true : localSuffixes.some((suffix) => name.endsWith(suffix));
}

/**
 * An OpenAI-compatible server is local when it is a Service of the cluster or at a private address;
 * any other URL is a hosted API, billed per use.
 */
export function classifyEndpoint(endpoint: AiOpenAiEndpoint): AiBillingHint | undefined {
  if (endpoint.kind === "service") {
    return { kind: "local", detail: "a Service in the cluster" };
  }

  if (endpoint.kind !== "url" || !endpoint.url.trim()) {
    return undefined;
  }

  let host: string;

  try {
    host = new URL(endpoint.url.includes("://") ? endpoint.url : `http://${endpoint.url}`).hostname;
  } catch {
    return undefined;
  }

  return isPrivateHost(host)
    ? { kind: "local", detail: `at ${host}, on your network` }
    : { kind: "pay-per-use", detail: `a hosted API at ${host}` };
}
