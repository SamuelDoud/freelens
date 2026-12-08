/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { parseClaudeStreamLine, parseCodexStreamLine } from "../common/cli-events";
import { buildClaudeArgs, buildClaudeMcpConfig, buildCodexArgs, codexMcpTokenVariable } from "./cli-args";
import { describeClaudeSettings, noSignIn, redactArgs } from "./cli-sign-in";
import type { ChildProcess } from "node:child_process";

import type { AiCliEvent } from "../common/cli-events";
import type { AiCliHost } from "./cli-host";
import type { AiCliSignIn } from "./cli-sign-in";

export interface CliTurn {
  readonly chatId: string;
  readonly provider: "claude" | "codex";
  readonly command: string;
  readonly prompt: string;
  readonly model: string;
  readonly effort: string;
  readonly systemPrompt: string;
  readonly resumeSessionId?: string;
  readonly mcpUrl: string;
  readonly mcpToken: string;
  /** Background work: no session is kept for it. */
  readonly ephemeral?: boolean;
  /** What Claude Code may spend in the turn, in US dollars: it stops itself there. */
  readonly maxBudgetUsd?: number;
}

export interface AiCliTurnsDependencies {
  /** Where the CLIs run now: this computer, or another host over SSH */
  host: () => AiCliHost;
  logInfo: (message: string) => void;
  logDebug?: (message: string) => void;
  /** The sign-in part of the user's own configuration of the CLI, which the turn's isolation leaves out */
  signIn?: (provider: "claude" | "codex", command: string) => Promise<AiCliSignIn>;
  /** How long a process has to end after SIGTERM before it is killed; see `terminate`. */
  killGraceMs?: number;
}

const defaultKillGraceMs = 3000;

const stderrTailBytes = 4000;

/** The turns of Claude Code and Codex: one process per turn, continuing the CLI's own session. */
export class AiCliTurns {
  private readonly running = new Map<string, ChildProcess>();
  /** Processes stopped by the user */
  private readonly killed = new WeakSet<ChildProcess>();
  private readonly closed = new WeakSet<ChildProcess>();

  constructor(private readonly dependencies: AiCliTurnsDependencies) {}

  /**
   * Runs the turn. Aborting `signal` stops it wherever it is: before the process exists it never
   * starts, afterwards the process is terminated. The chat's next turn has a signal of its own.
   */
  start(turn: CliTurn, onEvent: (event: AiCliEvent) => void, signal: AbortSignal) {
    let finished = false;
    const finish = (error?: string) => {
      if (!finished) {
        finished = true;
        onEvent(error ? { kind: "done", error } : { kind: "done" });
      }
    };

    void this.run(turn, onEvent, finish, signal).catch((error) =>
      finish(error instanceof Error ? error.message : String(error)),
    );
  }

  private async run(
    turn: CliTurn,
    onEvent: (event: AiCliEvent) => void,
    finish: (error?: string) => void,
    signal: AbortSignal,
  ) {
    if (signal.aborted) {
      finish("Stopped.");

      return;
    }

    const host = this.dependencies.host();
    const { workDir, emptyKubeconfig } = await host.workDir();
    // Freelens's MCP server as the host reaches it: itself, or through the SSH connection.
    const mcpUrl = await host.mcpUrl(turn.mcpUrl);
    const newSessionId = turn.resumeSessionId ? undefined : randomUUID();
    const mcpConfigPath = turn.provider === "claude" ? host.join(workDir, `mcp-${turn.chatId}.json`) : undefined;
    const signIn = (await this.dependencies.signIn?.(turn.provider, turn.command)) ?? noSignIn;
    const settingsPath = signIn.claudeSettings ? host.join(workDir, `settings-${turn.chatId}.json`) : undefined;
    const removeConfig = () => {
      // They hold the bearer token and maybe credentials: no reason to leave them on the host once the CLI has read them.
      for (const file of [mcpConfigPath, settingsPath]) {
        if (file) void host.remove(file).catch(() => {});
      }
    };
    let args: string[];
    let parse: (line: string) => AiCliEvent[];

    if (mcpConfigPath) {
      await host.writeFile(mcpConfigPath, JSON.stringify(buildClaudeMcpConfig(mcpUrl, turn.mcpToken)));

      if (settingsPath) {
        await host.writeFile(settingsPath, JSON.stringify(signIn.claudeSettings));
      }

      args = buildClaudeArgs({ ...turn, mcpUrl, mcpConfigPath, newSessionId, settingsPath });
      parse = parseClaudeStreamLine;
    } else {
      args = buildCodexArgs({ ...turn, mcpUrl, codexSignInArgs: signIn.codexArgs });
      parse = parseCodexStreamLine;
    }

    if (signal.aborted) {
      removeConfig();
      finish("Stopped.");

      return;
    }

    this.dependencies.logInfo(`[AI-CHAT]: starting ${turn.command} on ${host.label} for chat ${turn.chatId}`);
    this.dependencies.logDebug?.(
      `[AI-CHAT]: ${turn.command} ${redactArgs(args)}` +
        (settingsPath ? ` (${settingsPath}: ${describeClaudeSettings(signIn.claudeSettings)})` : "") +
        (Object.keys(signIn.env).length > 0 ? ` (sign-in variables: ${Object.keys(signIn.env).join(", ")})` : ""),
    );

    const child = await host
      .spawn(turn.command, args, {
        cwd: workDir,
        env: { ...signIn.env, KUBECONFIG: emptyKubeconfig, [codexMcpTokenVariable]: turn.mcpToken },
        readsStdin: false,
      })
      .catch((error) => {
        removeConfig();
        throw error;
      });

    this.running.set(turn.chatId, child);

    let stderrTail = "";

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-stderrTailBytes);
    });

    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => {
        for (const event of parse(line)) {
          if (event.kind === "done") {
            finish(event.error);
          } else {
            onEvent(event);
          }
        }
      });
    }

    child.on("error", (error: NodeJS.ErrnoException) => {
      this.running.delete(turn.chatId);
      removeConfig();
      finish(error.code === "ENOENT" ? `Freelens could not find "${turn.command}".` : error.message);
    });

    child.on("close", (code, signal) => {
      this.closed.add(child);
      this.running.delete(turn.chatId);
      removeConfig();

      // ssh ends with its own code when stopped, not with the signal.
      if (signal || this.killed.has(child)) {
        finish("Stopped.");
      } else if (code !== 0) {
        finish(stderrTail.trim() || `${turn.command} exited with code ${code}.`);
      } else {
        finish();
      }
    });

    if (signal.aborted) {
      this.terminate(child);
    } else {
      signal.addEventListener("abort", () => this.terminate(child), { once: true });
    }
  }

  /** SIGTERM, then SIGKILL when the process is still there after the grace: an agent can ignore the first. */
  private terminate(child: ChildProcess) {
    if (this.closed.has(child)) {
      return;
    }

    this.killed.add(child);

    const timer = setTimeout(() => {
      if (!this.closed.has(child)) {
        this.dependencies.logInfo("[AI-CHAT]: an agent process ignored SIGTERM, killing it");
        child.kill("SIGKILL");
      }
    }, this.dependencies.killGraceMs ?? defaultKillGraceMs);

    timer.unref();
    child.kill("SIGTERM");
  }
}
