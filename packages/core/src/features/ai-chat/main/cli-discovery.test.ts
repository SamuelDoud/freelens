/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiCliDiscovery } from "./cli-discovery";

import type { AiCliHost } from "./cli-host";

describe("AiCliDiscovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a CLI that does not answer as an error with the reason, not as signed out", async () => {
    vi.useFakeTimers();

    const host = {
      label: "this computer",
      connect: async () => {},
      workDir: async () => ({ workDir: "/w", emptyKubeconfig: "/w/k" }),
      resolveCommand: async (name: string) => (name === "codex" ? "/bin/codex" : undefined),
      // A process that never says anything.
      spawn: async () =>
        Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: vi.fn(),
        }),
    } as unknown as AiCliHost;
    const discovery = new AiCliDiscovery({
      host: () => host,
      configuredPaths: () => ({ claude: "", codex: "", muse: "" }),
      logWarn: () => {},
      readLocalClaudeSettings: () => undefined,
    });
    const refreshed = discovery.refresh();

    await vi.advanceTimersByTimeAsync(20_000);

    const { codex } = await refreshed;

    expect(codex.state).toBe("error");
    expect(codex.error).toMatch(/did not answer/);
    expect(codex.signedIn).toBeUndefined();
  });

  describe("asking each CLI how it signs in", () => {
    type Answer = { stdout?: string; code?: number };

    // A host whose CLIs answer each command line with what `answer` gives, or never.
    const fakeHost = (answer: (command: string, args: string[]) => Answer | undefined) => {
      const spawned: { command: string; args: string[] }[] = [];
      const host = {
        label: "this computer",
        remote: false,
        connect: async () => {},
        workDir: async () => ({ workDir: "/w", emptyKubeconfig: "/w/k" }),
        join: (...parts: string[]) => parts.join("/"),
        writeFile: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
        resolveCommand: async (name: string) => `/bin/${name}`,
        spawn: async (command: string, args: string[]) => {
          spawned.push({ command, args });

          const child = Object.assign(new EventEmitter(), {
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            kill: vi.fn(),
          });
          const reply = answer(command, args);

          if (reply) {
            setTimeout(() => {
              child.stdout.write(reply.stdout ?? "");
              child.emit("close", reply.code ?? 0);
            }, 0);
          }

          return child;
        },
      } as unknown as AiCliHost;

      return { host, spawned };
    };

    const discover = async (answer: (command: string, args: string[]) => Answer | undefined, settings?: object) => {
      const { host, spawned } = fakeHost(answer);
      const discovery = new AiCliDiscovery({
        host: () => host,
        configuredPaths: () => ({ claude: "", codex: "", muse: "" }),
        logWarn: () => {},
        readLocalClaudeSettings: () => (settings ? JSON.stringify(settings) : undefined),
      });

      return { result: await discovery.refresh(), spawned, host, discovery };
    };

    const line = (args: string[]) => args.join(" ");

    it("names Codex's custom provider where `codex login status` says it is not logged in", async () => {
      const { result } = await discover((command, args) => {
        if (!command.endsWith("codex")) return { code: 1 };

        switch (line(args)) {
          case "doctor --json":
            return {
              code: 1,
              stdout: JSON.stringify({
                checks: {
                  "auth.credentials": { status: "ok", details: { "provider auth env var": "CORP_KEY (present)" } },
                  "config.load": { status: "ok", details: { "model provider": "corp" } },
                },
              }),
            };
          case "login status":
            return { code: 1, stdout: "Not logged in\n" };
          default:
            return { stdout: "{}" };
        }
      });

      expect(result.codex.signedIn).toBe(true);
      expect(result.codex.signIn).toBe("custom provider");
      expect(result.codex.billing?.kind).toBe("pay-per-use");
    });

    it("says nothing of a Codex without doctor whose login status says not logged in", async () => {
      const { result } = await discover((command, args) => {
        if (!command.endsWith("codex")) return { code: 1 };

        switch (line(args)) {
          case "doctor --json":
            return { code: 2, stdout: "error: unrecognized subcommand 'doctor'" };
          case "login status":
            return { code: 1, stdout: "Not logged in\n" };
          default:
            return { stdout: "{}" };
        }
      });

      expect(result.codex.state).toBe("found");
      expect(result.codex.signedIn).toBeUndefined();
    });

    it("takes Muse's session for whether it can work, whatever `muse usage` says", async () => {
      const session = (reply: object) => (command: string, args: string[]) => {
        if (!command.endsWith("muse")) return { code: 1 };

        return line(args).startsWith("acp")
          ? {
              stdout: `${JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, ...reply })}\n`,
            }
          : { code: 1, stdout: "" };
      };

      const signedIn = await discover(session({ result: { sessionId: "s", configOptions: [] } }));
      const signedOut = await discover(session({ error: { code: -32000, message: "log in to Muse first" } }));

      expect(signedIn.result.muse.signedIn).toBe(true);
      expect(signedOut.result.muse.signedIn).toBe(false);
    });

    it("asks Claude Code for the account's models with the sign-in of the user's settings only", async () => {
      const { result, spawned, host } = await discover(
        (command, args) => {
          if (!command.endsWith("claude")) return { code: 1 };

          if (line(args) === "auth status") {
            return { stdout: JSON.stringify({ loggedIn: true, authMethod: "third_party", apiProvider: "bedrock" }) };
          }

          if (line(args) === "auth status --text") {
            return { stdout: "API provider: Amazon Bedrock\n" };
          }

          return args.includes("-p")
            ? { stdout: `${JSON.stringify({ type: "control_response", response: { response: { models: [] } } })}\n` }
            : { stdout: "2.1.339 (Claude Code)\n" };
        },
        { env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "work" }, hooks: { Stop: [] }, mcpServers: { x: {} } },
      );
      const probe = spawned.find(({ args }) => args.includes("-p"));

      expect(result.claude.signIn).toBe("Bedrock");
      expect(probe?.args[probe.args.indexOf("--setting-sources") + 1]).toBe("");
      expect(probe?.args[probe.args.indexOf("--settings") + 1]).toBe("/w/discovery-settings.json");
      expect(host.writeFile).toHaveBeenCalledWith(
        "/w/discovery-settings.json",
        JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "work" } }),
      );
      expect(host.remove).toHaveBeenCalledWith("/w/discovery-settings.json");
    });

    it("reads Codex's sign-in from the configuration as Codex resolves it", async () => {
      const { host, spawned } = fakeHost((command, args) =>
        line(args) === "app-server"
          ? {
              stdout: `${JSON.stringify({
                id: 2,
                result: { config: { model_provider: "corp", model_providers: { corp: { base_url: "https://x" } } } },
              })}\n`,
            }
          : undefined,
      );
      const reading = new AiCliDiscovery({
        host: () => host,
        configuredPaths: () => ({ claude: "", codex: "", muse: "" }),
        logWarn: () => {},
        readLocalClaudeSettings: () => undefined,
      });

      expect((await reading.signIn("codex", "/bin/codex")).codexArgs).toEqual([
        "-c",
        'model_provider="corp"',
        "-c",
        'model_providers.corp={base_url = "https://x"}',
      ]);
      expect(spawned[0].args).toEqual(["app-server"]);
    });
  });
});
