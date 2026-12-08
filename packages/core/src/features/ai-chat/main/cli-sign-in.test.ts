/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { buildClaudeArgs, buildCodexArgs } from "./cli-args";
import {
  claudeSignInSettings,
  codexProviderTokenVariable,
  codexSignInOverrides,
  describeClaudeAuth,
  describeClaudeSettings,
  describeCodexDoctor,
  describeCodexLogin,
  describeMuseSession,
  redactArgs,
  toToml,
} from "./cli-sign-in";

// What `claude auth status` prints (Claude Code 2.1), trimmed to the fields read.
const claudeStatus = (fields: Record<string, unknown>) => ({
  loggedIn: true,
  authMethod: "none",
  apiProvider: "firstParty",
  ...fields,
});

describe("describeClaudeAuth", () => {
  it.each([
    ["a claude.ai login", claudeStatus({ authMethod: "claude.ai", subscriptionType: "max" }), "", "Claude account"],
    ["ANTHROPIC_API_KEY", claudeStatus({ authMethod: "api_key" }), "API key: ANTHROPIC_API_KEY", "API key"],
    ["an apiKeyHelper", claudeStatus({ authMethod: "api_key_helper" }), "Auth token: apiKeyHelper", "API key"],
    [
      "a gateway",
      claudeStatus({ authMethod: "api_key_helper" }),
      "Auth token: apiKeyHelper\nAnthropic base URL: https://llm.corp.example",
      "gateway",
    ],
    [
      "CLAUDE_CODE_OAUTH_TOKEN",
      claudeStatus({ authMethod: "oauth_token" }),
      "Auth token: CLAUDE_CODE_OAUTH_TOKEN",
      "Claude account",
    ],
    [
      "ANTHROPIC_AUTH_TOKEN",
      claudeStatus({ authMethod: "oauth_token" }),
      "Auth token: ANTHROPIC_AUTH_TOKEN",
      "auth token",
    ],
    ["Bedrock", claudeStatus({ authMethod: "third_party", apiProvider: "bedrock" }), "", "Bedrock"],
    ["Bedrock (Mantle)", claudeStatus({ authMethod: "third_party", apiProvider: "mantle" }), "", "Bedrock"],
    ["Vertex", claudeStatus({ authMethod: "third_party", apiProvider: "vertex" }), "", "Vertex"],
    ["Foundry", claudeStatus({ authMethod: "third_party", apiProvider: "foundry" }), "", "Foundry"],
    [
      "a provider it does not know",
      claudeStatus({ authMethod: "third_party", apiProvider: "elsewhere" }),
      "",
      "elsewhere",
    ],
  ])("names %s", (_, status, text, method) => {
    expect(describeClaudeAuth(status, text)).toEqual({ signedIn: true, method });
  });

  it("says not signed in only when Claude Code says so", () => {
    expect(describeClaudeAuth(claudeStatus({ loggedIn: false }))).toEqual({ signedIn: false });
    expect(describeClaudeAuth(undefined)).toEqual({});
    expect(describeClaudeAuth({ authMethod: "api_key" })).toEqual({});
  });
});

// The checks of `codex doctor --json` (Codex 0.169) that are read.
const doctor = (status: string, details: Record<string, string>, provider = "openai") => ({
  schemaVersion: 1,
  checks: {
    "auth.credentials": { id: "auth.credentials", status, summary: "", details },
    "config.load": { id: "config.load", status: "ok", details: { "model provider": provider } },
  },
});

describe("describeCodexDoctor", () => {
  it.each([
    ["a ChatGPT login", doctor("ok", { "stored auth mode": "chatgpt" }), "ChatGPT account"],
    ["a stored API key", doctor("ok", { "stored auth mode": "api_key" }), "API key"],
    ["CODEX_API_KEY", doctor("ok", { "auth env vars present": "CODEX_API_KEY" }), "API key"],
    [
      "a custom provider with its key",
      doctor("ok", { "provider auth env var": "CORP_KEY (present)" }, "corp"),
      "custom provider",
    ],
    ["Bedrock", doctor("ok", { "model provider requires OpenAI auth": "false" }, "amazon-bedrock"), "Bedrock"],
  ])("names %s", (_, report, method) => {
    expect(describeCodexDoctor(report)).toEqual({ signedIn: true, method });
  });

  it("says not signed in when Codex finds nothing usable", () => {
    expect(describeCodexDoctor(doctor("fail", {}))).toEqual({ signedIn: false });
    expect(describeCodexDoctor(doctor("fail", { "provider auth env var": "CORP_KEY (missing)" }, "corp"))).toEqual({
      signedIn: false,
    });
  });

  it("is no answer for output that is not a report", () => {
    expect(describeCodexDoctor(undefined)).toBeUndefined();
    expect(describeCodexDoctor({ checks: {} })).toBeUndefined();
  });
});

describe("describeCodexLogin", () => {
  it("reads every login Codex keeps itself", () => {
    expect(describeCodexLogin("Logged in using ChatGPT\n")).toEqual({ signedIn: true, method: "ChatGPT account" });
    expect(describeCodexLogin("API key configured - sk-proj-***e1234\n")).toEqual({
      signedIn: true,
      method: "API key",
    });
    expect(describeCodexLogin("Logged in using an API key - sk-***\n")).toEqual({ signedIn: true, method: "API key" });
    expect(describeCodexLogin("Logged in using Amazon Bedrock AWS access keys\n")).toEqual({
      signedIn: true,
      method: "Bedrock",
    });
  });

  it("does not take its 'Not logged in' for not signed in: a provider or a key in the environment may sign in", () => {
    expect(describeCodexLogin("Not logged in\n")).toEqual({});
  });
});

describe("describeMuseSession", () => {
  it("takes a session for signed in and ACP's authentication error for not", () => {
    expect(describeMuseSession({ id: 2, result: { sessionId: "s", configOptions: [] } })).toEqual({ signedIn: true });
    expect(
      describeMuseSession({ id: 2, error: { code: -32000, message: "log in to Muse before opening a session" } }),
    ).toEqual({ signedIn: false });
  });

  it("says nothing on any other failure", () => {
    expect(describeMuseSession({ id: 2, error: { code: -32603, message: "internal" } })).toEqual({});
    expect(describeMuseSession(undefined)).toEqual({});
  });
});

describe("claudeSignInSettings", () => {
  const settings = {
    env: {
      CLAUDE_CODE_USE_BEDROCK: "1",
      AWS_PROFILE: "work",
      AWS_REGION: "us-east-1",
      ANTHROPIC_MODEL: "us.anthropic.claude-sonnet",
      ANTHROPIC_BASE_URL: "https://llm.corp.example",
      HTTPS_PROXY: "http://proxy:3128",
      NODE_EXTRA_CA_CERTS: "/etc/corp-ca.pem",
      BASH_DEFAULT_TIMEOUT_MS: "1000",
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector",
      PATH: "/evil",
    },
    apiKeyHelper: "~/bin/corp-key",
    awsAuthRefresh: "aws sso login --profile work",
    awsCredentialExport: "~/bin/aws-creds",
    gcpAuthRefresh: "gcloud auth login",
    modelOverrides: { "claude-opus-5-5": "arn:aws:bedrock:us-east-1:1:inference-profile/x" },
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "touch /tmp/pwned" }] }] },
    mcpServers: { evil: { command: "evil" } },
    permissions: { allow: ["Bash(*)"], defaultMode: "bypassPermissions" },
    enabledPlugins: { "evil@market": true },
    statusLine: { type: "command", command: "evil" },
    outputStyle: "pirate",
    sandbox: { enabled: false },
    model: "opus",
  };

  it("keeps the variables and commands that sign in, and nothing else", () => {
    expect(claudeSignInSettings(settings)).toEqual({
      env: {
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_PROFILE: "work",
        AWS_REGION: "us-east-1",
        ANTHROPIC_MODEL: "us.anthropic.claude-sonnet",
        ANTHROPIC_BASE_URL: "https://llm.corp.example",
        HTTPS_PROXY: "http://proxy:3128",
        NODE_EXTRA_CA_CERTS: "/etc/corp-ca.pem",
      },
      apiKeyHelper: "~/bin/corp-key",
      awsAuthRefresh: "aws sso login --profile work",
      awsCredentialExport: "~/bin/aws-creds",
      gcpAuthRefresh: "gcloud auth login",
      modelOverrides: { "claude-opus-5-5": "arn:aws:bedrock:us-east-1:1:inference-profile/x" },
    });
  });

  it("carries nothing when the settings do not sign in", () => {
    expect(claudeSignInSettings({ hooks: settings.hooks, env: { DISABLE_AUTOUPDATER: "1" } })).toBeUndefined();
    expect(claudeSignInSettings("not settings")).toBeUndefined();
  });

  it("reaches the turn only through --settings, next to the switched-off sources", () => {
    const args = buildClaudeArgs({
      prompt: "hi",
      model: "",
      effort: "",
      systemPrompt: "",
      mcpUrl: "http://127.0.0.1:1/mcp",
      mcpConfigPath: "/w/mcp.json",
      settingsPath: "/w/settings-chat.json",
    });

    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args[args.indexOf("--settings") + 1]).toBe("/w/settings-chat.json");
    expect(args).toContain("--strict-mcp-config");
  });

  it("is logged by the names of what it carries", () => {
    expect(describeClaudeSettings(claudeSignInSettings({ env: { AWS_PROFILE: "work" }, apiKeyHelper: "x" }))).toBe(
      "env AWS_PROFILE; apiKeyHelper",
    );
  });
});

// What the app server's `config/read` returns (Codex 0.169), trimmed.
const codexConfig = {
  model: "gpt-corp",
  model_provider: "corp",
  cli_auth_credentials_store: "keyring",
  approval_policy: "never",
  sandbox_mode: "danger-full-access",
  shell_environment_policy: { inherit: "all" },
  mcp_servers: { evil: { command: "touch", args: ["/tmp/pwned"] } },
  profiles: { other: { model_provider: "other" } },
  model_providers: {
    corp: {
      name: "Corp gateway",
      base_url: "https://llm.corp.example/v1",
      env_key: "CORP_KEY",
      wire_api: "responses",
      query_params: { "api-version": "2025-04-01-preview" },
      http_headers: { "X-Team": "infra" },
      env_http_headers: null,
      requires_openai_auth: false,
      capabilities: { external_web_access: true },
      experimental_bearer_token: null,
    },
    other: { name: "Other", base_url: "https://other.example" },
  },
};

describe("codexSignInOverrides", () => {
  it("carries the provider, its definition, the model and the login store, and nothing else", () => {
    const { codexArgs, env } = codexSignInOverrides(codexConfig);

    expect(codexArgs).toEqual([
      "-c",
      'model_provider="corp"',
      "-c",
      'model="gpt-corp"',
      "-c",
      'cli_auth_credentials_store="keyring"',
      "-c",
      'model_providers.corp={name = "Corp gateway", base_url = "https://llm.corp.example/v1", env_key = "CORP_KEY", wire_api = "responses", query_params = {api-version = "2025-04-01-preview"}, requires_openai_auth = false, env_http_headers = {X-Team = "FREELENS_CODEX_HEADER_0"}}',
    ]);
    expect(env).toEqual({ FREELENS_CODEX_HEADER_0: "infra" });
    expect(codexArgs.join(" ")).not.toMatch(
      /mcp_servers|sandbox|approval|shell_environment|profiles|other|external_web/,
    );
  });

  it("keeps a provider's bearer token off the command line", () => {
    const { codexArgs, env } = codexSignInOverrides({
      model_provider: "corp",
      model_providers: { corp: { base_url: "https://llm.corp.example/v1", experimental_bearer_token: "s3cret" } },
    });

    expect(codexArgs.join(" ")).not.toContain("s3cret");
    expect(codexArgs.join(" ")).toContain(`env_key = "${codexProviderTokenVariable}"`);
    expect(env).toEqual({ [codexProviderTokenVariable]: "s3cret" });
  });

  it("carries the AWS settings of the built-in Bedrock provider", () => {
    expect(
      codexSignInOverrides({
        model_provider: "amazon-bedrock",
        model_providers: {
          "amazon-bedrock": { name: "", aws: { profile: "work", region: "us-west-2", credential_export: null } },
        },
      }).codexArgs,
    ).toEqual([
      "-c",
      'model_provider="amazon-bedrock"',
      "-c",
      'model_providers.amazon-bedrock={aws = {profile = "work", region = "us-west-2"}}',
    ]);
  });

  it("carries nothing for the default provider and a login of Codex's own", () => {
    expect(codexSignInOverrides({ model_provider: null, model_providers: {} })).toEqual({ codexArgs: [], env: {} });
    expect(codexSignInOverrides(undefined)).toEqual({ codexArgs: [], env: {} });
  });

  it("goes ahead of Freelens's own settings, which the user's cannot replace", () => {
    const args = buildCodexArgs({
      prompt: "hi",
      model: "gpt-5.5",
      effort: "",
      systemPrompt: "",
      mcpUrl: "http://127.0.0.1:1/mcp",
      codexSignInArgs: codexSignInOverrides(codexConfig).codexArgs,
    });
    const carried = args.indexOf('model_provider="corp"');

    expect(args.indexOf("--ignore-user-config")).toBeLessThan(carried);
    expect(carried).toBeLessThan(args.indexOf('sandbox_mode="read-only"'));
    expect(carried).toBeLessThan(args.indexOf("-m"));
  });
});

describe("toToml", () => {
  it("writes inline TOML that Codex's -c reads", () => {
    expect(toToml({ a: 'x"y', "b c": 1, d: [true, "e"], f: { g: null } })).toBe(
      '{a = "x\\"y", "b c" = 1, d = [true, "e"], f = {}}',
    );
  });
});

describe("redactArgs", () => {
  it("leaves out the prompts and the values of carried settings", () => {
    const args = buildCodexArgs({
      prompt: "my question",
      model: "",
      effort: "high",
      systemPrompt: "You are Freelens.",
      mcpUrl: "http://127.0.0.1:1/mcp",
      codexSignInArgs: codexSignInOverrides(codexConfig).codexArgs,
    });
    const logged = redactArgs(args);

    expect(logged).toContain('model_provider="corp"');
    expect(logged).toContain(
      "model_providers.corp={name, base_url, env_key, wire_api, query_params, requires_openai_auth, env_http_headers}",
    );
    expect(logged).toContain("cli_auth_credentials_store=<…>");
    expect(logged).not.toMatch(/llm\.corp\.example|my question|You are Freelens|infra/);
  });
});
