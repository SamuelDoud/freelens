/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AiCliTurns } from "./cli-turns";

import type { AiCliEvent } from "../common/cli-events";
import type { AiCliHost } from "./cli-host";
import type { CliTurn } from "./cli-turns";

const turn: CliTurn = {
  chatId: "chat-1",
  provider: "claude",
  command: "claude",
  prompt: "hi",
  model: "",
  effort: "",
  systemPrompt: "",
  mcpUrl: "http://127.0.0.1:1/mcp/chat-1",
  mcpToken: "secret",
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = ({ ignoresSigterm = false } = {}) => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn((signal?: string) => {
      if (!ignoresSigterm || signal === "SIGKILL") {
        child.emit("close", null, signal);
      }

      return true;
    }),
  });
  let releaseSpawn: () => void = () => {};
  const spawnGate = new Promise<void>((resolve) => {
    releaseSpawn = resolve;
  });
  const host = {
    label: "host",
    workDir: async () => ({ workDir: "/w", emptyKubeconfig: "/w/k" }),
    mcpUrl: async (url: string) => url,
    join: (...parts: string[]) => parts.join("/"),
    writeFile: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    spawn: vi.fn(async () => {
      await spawnGate;

      return child;
    }),
  } as unknown as AiCliHost;
  const turns = new AiCliTurns({ host: () => host, logInfo: () => {}, killGraceMs: 50 });
  const events: AiCliEvent[] = [];

  return { child, host, turns, events, releaseSpawn };
};

describe("AiCliTurns", () => {
  it("terminates a process whose turn was aborted while it was being started", async () => {
    const { child, turns, events, releaseSpawn } = setup();
    const abort = new AbortController();

    turns.start(turn, (event) => events.push(event), abort.signal);
    await flush();

    abort.abort();
    releaseSpawn();
    await flush();

    expect(child.kill).toHaveBeenCalled();
    expect(events).toEqual([{ kind: "done", error: "Stopped." }]);
  });

  it("never spawns a turn aborted before it starts", async () => {
    const { host, turns, events } = setup();

    turns.start(turn, (event) => events.push(event), AbortSignal.abort());
    await flush();

    expect(host.spawn).not.toHaveBeenCalled();
    expect(events).toEqual([{ kind: "done", error: "Stopped." }]);
  });

  it("leaves a process alone that ended before its turn was aborted", async () => {
    const { child, turns, releaseSpawn } = setup();
    const abort = new AbortController();

    turns.start(turn, () => {}, abort.signal);
    releaseSpawn();
    await flush();
    child.emit("close", 0, null);
    abort.abort();

    expect(child.kill).not.toHaveBeenCalled();
  });

  it("removes the file that holds the token once the process has ended", async () => {
    const { child, host, turns, releaseSpawn } = setup();

    turns.start(turn, () => {}, new AbortController().signal);
    releaseSpawn();
    await flush();
    child.emit("close", 0, null);

    expect(host.remove).toHaveBeenCalledWith("/w/mcp-chat-1.json");
  });

  it("passes the sign-in of the user's settings in a file of its own, removed with the token's", async () => {
    const { child, host, releaseSpawn } = setup();
    const turns = new AiCliTurns({
      host: () => host,
      logInfo: () => {},
      signIn: async () => ({ claudeSettings: { env: { AWS_PROFILE: "work" } }, codexArgs: [], env: {} }),
    });

    turns.start(turn, () => {}, new AbortController().signal);
    releaseSpawn();
    await flush();

    const [, args] = vi.mocked(host.spawn).mock.calls[0] as unknown as [string, string[]];

    expect(host.writeFile).toHaveBeenCalledWith(
      "/w/settings-chat-1.json",
      JSON.stringify({ env: { AWS_PROFILE: "work" } }),
    );
    expect(args[args.indexOf("--settings") + 1]).toBe("/w/settings-chat-1.json");

    child.emit("close", 0, null);

    expect(host.remove).toHaveBeenCalledWith("/w/settings-chat-1.json");
  });

  it("gives Codex its provider's overrides, and their secrets through the environment", async () => {
    const { host, releaseSpawn } = setup();
    const logged: string[] = [];
    const turns = new AiCliTurns({
      host: () => host,
      logInfo: () => {},
      logDebug: (message) => logged.push(message),
      signIn: async () => ({
        codexArgs: [
          "-c",
          'model_provider="corp"',
          "-c",
          'model_providers.corp={env_key = "FREELENS_CODEX_PROVIDER_TOKEN"}',
        ],
        env: { FREELENS_CODEX_PROVIDER_TOKEN: "s3cret" },
      }),
    });

    turns.start({ ...turn, provider: "codex", command: "codex" }, () => {}, new AbortController().signal);
    releaseSpawn();
    await flush();

    const [, args, options] = vi.mocked(host.spawn).mock.calls[0] as unknown as [
      string,
      string[],
      { env: Record<string, string> },
    ];

    expect(args).toContain('model_provider="corp"');
    expect(options.env.FREELENS_CODEX_PROVIDER_TOKEN).toBe("s3cret");
    expect(logged.join("\n")).toContain("model_providers.corp={env_key}");
    expect(logged.join("\n")).toContain("sign-in variables: FREELENS_CODEX_PROVIDER_TOKEN");
    expect(logged.join("\n")).not.toContain("s3cret");
  });

  describe("stopping a running turn", () => {
    const startRunning = async (options?: { ignoresSigterm?: boolean }) => {
      const context = setup(options);

      const abort = new AbortController();

      context.turns.start(turn, (event) => context.events.push(event), abort.signal);
      context.releaseSpawn();
      await flush();

      return { ...context, abort };
    };

    it("ends a process that obeys SIGTERM without killing it", async () => {
      const { child, abort } = await startRunning();

      abort.abort();
      await sleep(120);

      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    });

    it("kills a process that ignores SIGTERM once the grace has passed", async () => {
      const { child, abort, events } = await startRunning({ ignoresSigterm: true });

      abort.abort();

      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(events).toEqual([]);

      await sleep(120);

      expect(child.kill).toHaveBeenLastCalledWith("SIGKILL");
      expect(events).toEqual([{ kind: "done", error: "Stopped." }]);
    });
  });
});
