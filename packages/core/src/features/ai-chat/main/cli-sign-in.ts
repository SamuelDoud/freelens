/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** Whether a CLI can reach a model, and how, as the user knows it: "Claude account", "API key", "Bedrock"… */
export interface AiCliSignInState {
  /** Undefined when the CLI does not say. */
  readonly signedIn?: boolean;
  readonly method?: string;
}

/**
 * The part of the user's own configuration that signs a CLI in, carried into a turn whose other
 * settings Freelens leaves out.
 */
export interface AiCliSignIn {
  /** For Claude Code: the settings to pass with `--settings`. */
  readonly claudeSettings?: Readonly<Record<string, unknown>>;
  /** For Codex: `-c` overrides. */
  readonly codexArgs: readonly string[];
  /** Variables for the process, holding what must not show on a command line. */
  readonly env: Readonly<Record<string, string>>;
}

export const noSignIn: AiCliSignIn = { codexArgs: [], env: {} };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const claudeProviders: Record<string, string> = {
  bedrock: "Bedrock",
  mantle: "Bedrock",
  vertex: "Vertex",
  foundry: "Foundry",
  anthropicAws: "Claude Platform on AWS",
  anthropicGoogleCloud: "Claude Platform on Google Cloud",
};

/**
 * From `claude auth status` (JSON) and `claude auth status --text`, which reads the same settings
 * and environment Claude Code signs in with. The text names the gateway's base URL, which the JSON
 * leaves out, and which environment variable holds a token.
 */
export function describeClaudeAuth(status: unknown, text = ""): AiCliSignInState {
  if (!isRecord(status) || typeof status.loggedIn !== "boolean") {
    return {};
  }

  if (!status.loggedIn) {
    return { signedIn: false };
  }

  const provider = typeof status.apiProvider === "string" ? status.apiProvider : "firstParty";

  if (provider !== "firstParty") {
    return { signedIn: true, method: claudeProviders[provider] ?? provider };
  }

  if (/^Anthropic base URL:/m.test(text)) {
    return { signedIn: true, method: "gateway" };
  }

  switch (status.authMethod) {
    case "claude.ai":
      return { signedIn: true, method: "Claude account" };
    case "api_key":
    case "api_key_helper":
      return { signedIn: true, method: "API key" };
    case "oauth_token":
      return {
        signedIn: true,
        method: /^Auth token: CLAUDE_CODE_OAUTH_TOKEN/m.test(text) ? "Claude account" : "auth token",
      };
    default:
      return { signedIn: true };
  }
}

const reportCheck = (report: Record<string, unknown>, id: string) => {
  const check = isRecord(report.checks) ? report.checks[id] : undefined;

  return isRecord(check) ? check : undefined;
};

const detail = (check: Record<string, unknown> | undefined, name: string) => {
  const value = isRecord(check?.details) ? check.details[name] : undefined;

  return typeof value === "string" ? value : undefined;
};

/**
 * From `codex doctor --json`, whose `auth.credentials` check weighs every way Codex signs in: its
 * login, an API key in the environment, and a model provider of the configuration with its own
 * key, command or cloud credentials. Undefined when the output is not such a report.
 */
export function describeCodexDoctor(report: unknown): AiCliSignInState | undefined {
  const auth = isRecord(report) ? reportCheck(report, "auth.credentials") : undefined;

  if (!isRecord(report) || !auth) {
    return undefined;
  }

  const signedIn =
    auth.status === "ok" || auth.status === "warning" ? true : auth.status === "fail" ? false : undefined;
  const provider = detail(reportCheck(report, "config.load"), "model provider");

  if (signedIn === false) {
    return { signedIn };
  }

  if (provider && provider !== "openai") {
    return {
      signedIn,
      method: provider.startsWith("amazon-bedrock") ? "Bedrock" : provider === "gcp" ? "Vertex" : "custom provider",
    };
  }

  const stored = detail(auth, "stored auth mode") ?? "";

  if (/chatgpt/i.test(stored)) {
    return { signedIn, method: "ChatGPT account" };
  }

  if (/api.?key/i.test(stored) || detail(auth, "auth env vars present")) {
    return { signedIn, method: "API key" };
  }

  return stored ? { signedIn, method: stored.replace(/_/g, " ") } : { signedIn };
}

/**
 * From `codex login status`, for a Codex without `doctor`. It reports only the login Codex keeps
 * itself, so its "Not logged in" says nothing of a model provider or a key in the environment.
 */
export function describeCodexLogin(output: string): AiCliSignInState {
  if (/api key configured/i.test(output)) {
    return { signedIn: true, method: "API key" };
  }

  const line = output
    .split(/\r?\n/)
    .find((each) => /^\s*logged in using/i.test(each))
    ?.trim();

  if (!line) {
    return {};
  }

  if (/chatgpt/i.test(line)) {
    return { signedIn: true, method: "ChatGPT account" };
  }

  if (/bedrock/i.test(line)) {
    return { signedIn: true, method: "Bedrock" };
  }

  return { signedIn: true, method: /api key/i.test(line) ? "API key" : line.replace(/^logged in using\s*/i, "") };
}

/**
 * From Muse's reply to ACP `session/new`, which is what a turn sends first: a session means Muse
 * can work, and ACP's "authentication required" error (-32000) means it is not signed in.
 */
export function describeMuseSession(reply: unknown): AiCliSignInState {
  if (!isRecord(reply)) {
    return {};
  }

  if (isRecord(reply.result)) {
    return { signedIn: true };
  }

  const error = isRecord(reply.error) ? reply.error : undefined;

  return error?.code === -32000 ? { signedIn: false } : {};
}

// The variables that choose and reach Claude's API: the provider, its credentials and region, the
// model names it needs, proxies and certificates.
const claudeSignInVariables = [
  "ANTHROPIC_.+",
  "CLAUDE_CODE_USE_.+",
  "CLAUDE_CODE_SKIP_.+_AUTH",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_API_KEY_HELPER_TTL_MS",
  "CLAUDE_CODE_CLIENT_(CERT|KEY|KEY_PASSPHRASE)",
  "CLAUDE_CODE_CERT_STORE",
  "CLAUDE_CODE_DISABLE_AUTH_REFRESH_LOCK",
  "CLAUDE_CODE_AWS_CHAIN_RESOLVE_TIMEOUT_MS",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
  "CLAUDE_CODE_GATEWAY_.+",
  "AWS_.+",
  "GOOGLE_.+",
  "GCLOUD_.+",
  "CLOUDSDK_.+",
  "CLOUD_ML_REGION",
  "VERTEX_REGION_.+",
  "AZURE_.+",
  "(HTTP|HTTPS|NO)_PROXY",
  "(http|https|no)_proxy",
  "NODE_EXTRA_CA_CERTS",
];
const claudeSignInVariable = new RegExp(`^(?:${claudeSignInVariables.join("|")})$`);

// The settings that sign in: commands that produce or refresh credentials, and the provider's
// names of the models.
const claudeSignInKeys = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "modelOverrides"];

/**
 * The sign-in part of Claude Code's user settings, which `--setting-sources ""` leaves out with
 * the rest: the variables of `env` that choose and reach the API, and the credential commands.
 * Hooks, MCP servers, permissions, plugins and everything else stay out. Undefined when nothing
 * of it is set.
 */
export function claudeSignInSettings(settings: unknown): Record<string, unknown> | undefined {
  if (!isRecord(settings)) {
    return undefined;
  }

  const picked: Record<string, unknown> = {};
  const env = isRecord(settings.env)
    ? Object.fromEntries(
        Object.entries(settings.env).filter(
          ([name, value]) => claudeSignInVariable.test(name) && typeof value === "string",
        ),
      )
    : {};

  if (Object.keys(env).length > 0) {
    picked.env = env;
  }

  for (const key of claudeSignInKeys) {
    const value = settings[key];

    if ((typeof value === "string" && value) || (key === "modelOverrides" && isRecord(value))) {
      picked[key] = value;
    }
  }

  return Object.keys(picked).length > 0 ? picked : undefined;
}

// The top-level settings of Codex that choose the provider and the stored login it uses.
const codexSignInKeys = [
  "model_provider",
  "model",
  "openai_base_url",
  "chatgpt_base_url",
  "cli_auth_credentials_store",
  "forced_login_method",
  "forced_chatgpt_workspace_id",
  "preferred_auth_method",
];

// What a model provider needs to reach its API and sign in to it.
const codexProviderKeys = [
  "name",
  "base_url",
  "env_key",
  "env_key_instructions",
  "wire_api",
  "query_params",
  "env_http_headers",
  "requires_openai_auth",
  "auth",
  "aws",
  "project_id",
  "location",
  "credential_file",
  "gateway_oauth",
  "model_catalog_url",
  "request_max_retries",
  "stream_max_retries",
  "stream_idle_timeout_ms",
  "websocket_connect_timeout_ms",
  "supports_websockets",
];

const bareKey = /^[A-Za-z0-9_-]+$/;

const tomlKey = (key: string) => (bareKey.test(key) ? key : JSON.stringify(key));

/** A value as TOML, inline: what Codex's `-c key=value` reads. */
export function toToml(value: unknown): string | undefined {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }

  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return String(value);
  }

  if (Array.isArray(value)) {
    const items = value.map(toToml);

    return items.every((item) => item !== undefined) ? `[${items.join(", ")}]` : undefined;
  }

  if (isRecord(value)) {
    const entries = Object.entries(value).flatMap(([key, each]) => {
      const toml = each === null || each === undefined ? undefined : toToml(each);

      return toml === undefined ? [] : [`${tomlKey(key)} = ${toml}`];
    });

    return `{${entries.join(", ")}}`;
  }

  return undefined;
}

/** The variable that carries a provider's bearer token, kept off the command line. */
export const codexProviderTokenVariable = "FREELENS_CODEX_PROVIDER_TOKEN";

const codexHeaderVariable = (index: number) => `FREELENS_CODEX_HEADER_${index}`;

/**
 * The sign-in part of Codex's configuration, as Codex resolves it (app-server `config/read`), as
 * `-c` overrides for a turn that runs with `--ignore-user-config`: the model provider and its
 * definition, the model, and where the login is kept. MCP servers, the sandbox, approvals, shell
 * and environment policies and profiles stay out. A provider's static headers and bearer token go
 * through the process's environment, not its command line, which other users of the host can see.
 */
export function codexSignInOverrides(config: unknown): AiCliSignIn {
  if (!isRecord(config)) {
    return noSignIn;
  }

  const args: string[] = [];
  const env: Record<string, string> = {};

  for (const key of codexSignInKeys) {
    const value = config[key];

    if (typeof value === "string" && value) {
      args.push("-c", `${key}=${JSON.stringify(value)}`);
    }
  }

  const providerId = typeof config.model_provider === "string" ? config.model_provider : "";
  const provider =
    providerId && bareKey.test(providerId) && isRecord(config.model_providers)
      ? config.model_providers[providerId]
      : undefined;

  if (isRecord(provider)) {
    const table: Record<string, unknown> = {};

    for (const key of codexProviderKeys) {
      const value = provider[key];

      if (value !== null && value !== undefined && value !== "") {
        table[key] = value;
      }
    }

    if (isRecord(provider.http_headers)) {
      const headers = { ...(isRecord(table.env_http_headers) ? table.env_http_headers : {}) };

      Object.entries(provider.http_headers).forEach(([name, value], index) => {
        if (typeof value === "string") {
          env[codexHeaderVariable(index)] = value;
          headers[name] = codexHeaderVariable(index);
        }
      });
      table.env_http_headers = headers;
    }

    if (
      typeof provider.experimental_bearer_token === "string" &&
      provider.experimental_bearer_token &&
      !table.env_key
    ) {
      env[codexProviderTokenVariable] = provider.experimental_bearer_token;
      table.env_key = codexProviderTokenVariable;
    }

    const toml = toToml(table);

    if (toml && toml !== "{}") {
      args.push("-c", `model_providers.${providerId}=${toml}`);
    }
  }

  return { codexArgs: args, env };
}

const safeOverride =
  /^(sandbox_mode|approval_policy|model_provider|model|model_reasoning_effort|mcp_servers\.freelens\.[a-z_]+)=/;

/**
 * A turn's command line for the log: the prompts left out, and of each setting carried over only
 * its names, never a value that could be a credential.
 */
export function redactArgs(args: readonly string[]): string {
  const shown: string[] = [];

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const previous = args[index - 1];

    if (previous === "--system-prompt" || previous === "--") {
      shown.push("<…>");
    } else if (previous === "-c" && !safeOverride.test(arg)) {
      const [key, value = ""] = arg.split(/=(.*)/s);
      const names = [...value.matchAll(/(?:^\{|, )([A-Za-z0-9_"-]+) = /g)].map((match) => match[1]);

      shown.push(names.length > 0 ? `${key}={${names.join(", ")}}` : `${key}=<…>`);
    } else {
      shown.push(arg);
    }
  }

  return shown.map((arg) => (arg === "" || /\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");
}

/** What a Claude Code `--settings` file carries, by name only. */
export function describeClaudeSettings(settings: Readonly<Record<string, unknown>> | undefined): string {
  if (!settings) {
    return "nothing";
  }

  return Object.entries(settings)
    .map(([key, value]) => (key === "env" && isRecord(value) ? `env ${Object.keys(value).join(", ")}` : key))
    .join("; ");
}
