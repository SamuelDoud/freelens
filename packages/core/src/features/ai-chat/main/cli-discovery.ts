/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import path from "node:path";
import { classifyClaudeAuth, classifyCodexLogin, museBillingHint } from "../../ai-spending/common/sources";
import {
  initialAiDiscovery,
  parseClaudeModels,
  parseCodexModels,
  parseMuseDefaultEffort,
  parseMuseModels,
} from "../common/discovery";
import { aiCliCommands, aiCliProviderIds } from "../common/providers";
import {
  claudeSignInSettings,
  codexSignInOverrides,
  describeClaudeAuth,
  describeCodexDoctor,
  describeCodexLogin,
  describeMuseSession,
  noSignIn,
} from "./cli-sign-in";
import { parseMuseAllowance } from "./muse-acp";

import type { AiPlanWindow } from "../../ai-spending/common/accounting";
import type { AiBillingHint } from "../../ai-spending/common/sources";
import type { AiCliModel, AiCliStatus, AiDiscovery } from "../common/discovery";
import type { AiCliProviderId } from "../common/providers";
import type { AiCliHost } from "./cli-host";
import type { AiCliSignIn, AiCliSignInState } from "./cli-sign-in";

export interface AiCliDiscoveryDependencies {
  /** Where the CLIs run now: this computer, or another host over SSH */
  host: () => AiCliHost;
  /** The paths set in the preferences; empty finds the command on the PATH. */
  configuredPaths: () => Readonly<Record<AiCliProviderId, string>>;
  logWarn: (message: string) => void;
  /** Claude Code's user settings on this computer, as their file holds them; undefined when there is none. */
  readLocalClaudeSettings: () => string | undefined;
}

interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const timeoutMs = 15_000;

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);

const parseJsonLines = (text: string) =>
  lines(text).flatMap((line) => {
    try {
      return [JSON.parse(line) as Record<string, any>];
    } catch {
      return [];
    }
  });

// The user settings of Claude Code on a remote host, where its login shell's CLAUDE_CONFIG_DIR applies.
const readRemoteClaudeSettings = 'cat "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" 2>/dev/null; exit 0';

/**
 * Finds the command-line agents installed on this computer and asks each what it offers: its
 * version, whether it is signed in and how, and its models with their efforts. Nothing is listed in
 * Freelens itself, so that a new model shows as soon as the CLI knows it.
 */
export class AiCliDiscovery {
  private current: AiDiscovery = initialAiDiscovery;
  private pending?: Promise<AiDiscovery>;
  private readonly listeners = new Set<(discovery: AiDiscovery) => void>();
  private discoveredOn?: string;
  private workDir = "";

  constructor(private readonly dependencies: AiCliDiscoveryDependencies) {}

  get(): AiDiscovery {
    return this.current;
  }

  onChange(listener: (discovery: AiDiscovery) => void) {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  /** Asks every CLI again; a refresh while one runs joins it. */
  refresh(): Promise<AiDiscovery> {
    this.pending ??= this.discoverAll().finally(() => {
      this.pending = undefined;
    });

    return this.pending;
  }

  /** The command a CLI runs as on its host: the preference's path, or the first match on the PATH. */
  resolveCommand(provider: AiCliProviderId): Promise<string | undefined> {
    return this.dependencies
      .host()
      .resolveCommand(aiCliCommands[provider], this.dependencies.configuredPaths()[provider]);
  }

  /**
   * How much of each window of Muse's allowance is used, from `muse usage --json`, which asks
   * Muse's service without a model turn. Muse's stream does not report it.
   */
  async musePlanUsage(): Promise<AiPlanWindow[]> {
    const command = await this.resolveCommand("muse");

    if (!command) {
      return [];
    }

    const { stdout } = await this.run(command, ["usage", "--json"]);

    return parseMuseAllowance(stdout);
  }

  /**
   * The part of the user's own configuration of a CLI that signs it in, read on the CLI's host at
   * each call, for a turn that leaves out the rest of that configuration. Nothing when it cannot be
   * read: the turn then signs in as the CLI does without it.
   */
  async signIn(provider: "claude" | "codex", command: string): Promise<AiCliSignIn> {
    const host = this.dependencies.host();

    try {
      const { workDir } = await host.workDir();

      if (provider === "claude") {
        const text = host.remote
          ? (await this.run("/bin/sh", ["-c", readRemoteClaudeSettings], { cwd: workDir })).stdout
          : this.dependencies.readLocalClaudeSettings();
        const claudeSettings = text?.trim() ? claudeSignInSettings(JSON.parse(text)) : undefined;

        return claudeSettings ? { ...noSignIn, claudeSettings } : noSignIn;
      }

      // The app server resolves the configuration as Codex does: its CODEX_HOME, defaults and managed layers.
      const { stdout } = await this.run(command, ["app-server"], {
        cwd: workDir,
        input: [
          { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "freelens", version: "1" } } },
          { jsonrpc: "2.0", method: "initialized" },
          { jsonrpc: "2.0", id: 2, method: "config/read", params: {} },
        ]
          .map((message) => JSON.stringify(message))
          .join("\n")
          .concat("\n"),
        until: (output) => parseJsonLines(output).some((line) => line.id === 2),
        keepStdinOpen: true,
      });
      const reply = parseJsonLines(stdout).find((line) => line.id === 2);

      return codexSignInOverrides(reply?.result?.config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.dependencies.logWarn(`[AI-CHAT]: reading how ${provider} signs in on ${host.label} failed: ${message}`);

      return noSignIn;
    }
  }

  /** The host the CLIs were last found on */
  get host(): string | undefined {
    return this.discoveredOn;
  }

  private async discoverAll(): Promise<AiDiscovery> {
    const host = this.dependencies.host();

    this.publish(
      Object.fromEntries(
        aiCliProviderIds.map((provider) => [provider, { ...this.current[provider], state: "checking" as const }]),
      ) as unknown as AiDiscovery,
    );

    let statuses: AiCliStatus[];

    try {
      // Connecting asks the user what the host wants, once for all the CLIs.
      await host.connect();
      this.workDir = (await host.workDir()).workDir;
      statuses = await Promise.all(aiCliProviderIds.map((provider) => this.discover(provider)));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.dependencies.logWarn(`[AI-CHAT]: connecting to ${host.label} failed: ${message}`);
      statuses = aiCliProviderIds.map((provider) => ({
        provider,
        state: "error" as const,
        models: [],
        error: `Could not reach ${host.label}: ${message}`,
        checkedAt: Date.now(),
      }));
    }

    statuses = statuses.map((status) => ({ ...status, host: host.label }));
    this.discoveredOn = host.label;

    this.publish(Object.fromEntries(statuses.map((status) => [status.provider, status])) as unknown as AiDiscovery);

    return this.current;
  }

  private publish(discovery: AiDiscovery) {
    this.current = discovery;

    for (const listener of this.listeners) {
      listener(discovery);
    }
  }

  private async discover(provider: AiCliProviderId): Promise<AiCliStatus> {
    const command = await this.resolveCommand(provider);
    const checkedAt = Date.now();

    if (!command) {
      return { provider, state: "missing", models: [], checkedAt };
    }

    try {
      const [version, account, catalog] = await Promise.all([
        this.version(command),
        this.account(provider, command),
        this.models(provider, command),
      ]);
      const signedIn = catalog.signIn?.signedIn ?? account.signedIn;
      const method = signedIn === false ? undefined : (catalog.signIn?.method ?? account.method);

      return {
        provider,
        state: "found",
        path: command,
        version,
        signedIn,
        ...(method ? { signIn: method } : {}),
        ...(account.billing ? { billing: account.billing } : {}),
        models: catalog.models,
        checkedAt,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.dependencies.logWarn(`[AI-CHAT]: discovering ${provider} failed: ${message}`);

      return { provider, state: "error", path: command, models: [], error: message, checkedAt };
    }
  }

  private async version(command: string) {
    const { stdout, stderr } = await this.run(command, ["--version"]);

    return lines(stdout || stderr)[0]?.trim();
  }

  /**
   * Whether the CLI can reach a model and how it signs in, and how that is paid for: a plan, or per
   * use. "Not signed in" only where the CLI itself says nothing usable is set up.
   */
  private async account(
    provider: AiCliProviderId,
    command: string,
  ): Promise<AiCliSignInState & { billing?: AiBillingHint }> {
    switch (provider) {
      case "claude": {
        const [json, text] = await Promise.all([
          this.run(command, ["auth", "status"]),
          this.run(command, ["auth", "status", "--text"]),
        ]);
        let status: Record<string, unknown> | undefined;

        // It prints one JSON document, over several lines.
        try {
          status = JSON.parse(json.stdout) as Record<string, unknown>;
        } catch {
          status = undefined;
        }

        return { ...describeClaudeAuth(status, text.stdout), billing: classifyClaudeAuth(status) };
      }
      case "codex": {
        const [doctor, login] = await Promise.all([
          // Older Codex has no doctor; one that hangs on a network check is no answer either.
          this.run(command, ["doctor", "--json"]).catch(() => undefined),
          this.run(command, ["login", "status"]),
        ]);
        const output = login.stdout + login.stderr;
        let report: unknown;

        try {
          report = doctor ? JSON.parse(doctor.stdout) : undefined;
        } catch {
          report = undefined;
        }

        const state = describeCodexDoctor(report) ?? describeCodexLogin(output);
        const billing =
          classifyCodexLogin(output) ??
          (state.signedIn && state.method && state.method !== "ChatGPT account"
            ? { kind: "pay-per-use" as const, detail: `signed in with ${state.method}` }
            : undefined);

        return { ...state, billing };
      }
      case "muse":
        // Whether Muse can work is told by the session its models come from.
        return { billing: museBillingHint };
    }
  }

  private async models(
    provider: AiCliProviderId,
    command: string,
  ): Promise<{ models: AiCliModel[]; signIn?: AiCliSignInState }> {
    switch (provider) {
      case "claude": {
        // The account's models need its sign-in, which `--setting-sources ""` would leave out.
        const { claudeSettings } = await this.signIn("claude", command);
        const settingsPath = claudeSettings
          ? this.dependencies.host().join(this.workDir, "discovery-settings.json")
          : undefined;

        if (settingsPath) {
          await this.dependencies.host().writeFile(settingsPath, JSON.stringify(claudeSettings));
        }

        // The control protocol answers `initialize` with the models of the signed-in account,
        // without starting a turn.
        const { stdout } = await this.run(
          command,
          [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--tools",
            "",
            "--strict-mcp-config",
            "--setting-sources",
            "",
            ...(settingsPath ? ["--settings", settingsPath] : []),
          ],
          {
            input: `${JSON.stringify({ type: "control_request", request_id: "freelens-models", request: { subtype: "initialize" } })}\n`,
            until: (output) => output.includes('"control_response"'),
            keepStdinOpen: true,
          },
        ).finally(() => {
          if (settingsPath)
            void this.dependencies
              .host()
              .remove(settingsPath)
              .catch(() => {});
        });
        const reply = parseJsonLines(stdout).find((line) => line.type === "control_response");

        return { models: parseClaudeModels(reply?.response?.response) };
      }
      case "codex": {
        const { stdout } = await this.run(command, ["debug", "models"]);

        return { models: parseCodexModels(JSON.parse(stdout)) };
      }
      case "muse": {
        // Muse lists its models as the options of the `model` config option of a new ACP session.
        const { stdout } = await this.run(command, ["acp", "--no-session-log"], {
          input: [
            { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } },
            {
              jsonrpc: "2.0",
              id: 2,
              method: "session/new",
              params: { cwd: this.workDir, mcpServers: [] },
            },
          ]
            .map((message) => JSON.stringify(message))
            .join("\n")
            .concat("\n"),
          until: (output) => parseJsonLines(output).some((line) => line.id === 2),
          keepStdinOpen: true,
        });
        const session = parseJsonLines(stdout).find((line) => line.id === 2);
        const models = await Promise.all(
          parseMuseModels(session?.result).map(async (model) => {
            const profile = await this.run(command, ["model-profile", "show", model.id]).catch(() => undefined);
            const defaultEffort = profile ? parseMuseDefaultEffort(profile.stdout) : undefined;

            return defaultEffort ? { ...model, defaultEffort } : model;
          }),
        );

        return { models, signIn: describeMuseSession(session) };
      }
    }
  }

  private run(
    command: string,
    args: string[],
    options: { input?: string; until?: (stdout: string) => boolean; keepStdinOpen?: boolean; cwd?: string } = {},
  ): Promise<ProcessResult> {
    const spawned = this.dependencies
      .host()
      .spawn(command, args, { cwd: options.cwd ?? this.workDir, env: {}, readsStdin: true });

    return spawned.then(
      (child) =>
        new Promise((resolve, reject) => {
          let stdout = "";
          let stderr = "";
          let settled = false;
          const finish = (result: Omit<ProcessResult, "stdout" | "stderr">) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve({ ...result, stdout, stderr });
            }
          };
          const timer = setTimeout(() => {
            child.kill?.();

            if (!settled) {
              settled = true;
              // Not an answer: "not signed in" or "no models" would be wrong.
              reject(new Error(`${path.basename(command)} ${args.join(" ")} did not answer in ${timeoutMs / 1000} s.`));
            }
          }, timeoutMs);

          child.on("error", (error) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(error);
            }
          });
          child.stdout?.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");

            if (options.until?.(stdout)) {
              child.kill();
              finish({ code: 0 });
            }
          });
          child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("close", (code) => finish({ code }));

          // A command that exits at once leaves the write below without a reader.
          child.stdin?.on("error", () => {});

          if (options.input !== undefined) {
            child.stdin?.write(options.input);
          }

          // Most commands read their stdin to its end; the protocol servers stop when it closes.
          if (!options.keepStdinOpen) {
            child.stdin?.end();
          }
        }),
    );
  }
}
