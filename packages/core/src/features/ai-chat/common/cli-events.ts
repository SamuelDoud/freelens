/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { AiPlanWindow } from "../../ai-spending/common/accounting";
import type { AiTokenUsage } from "../../ai-spending/common/prices";

/** What a turn of a command-line agent reports, in the order it reports it. */
export type AiCliEvent =
  /** The agent's session id, to resume the conversation on the next turn. */
  | { readonly kind: "session"; readonly sessionId: string; readonly model?: string }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "tool-call"; readonly id: string; readonly name: string; readonly args: unknown }
  | { readonly kind: "tool-result"; readonly id: string; readonly isError: boolean }
  /**
   * The tokens of one model call (`messageId`, reported again for each block of the message) or,
   * when `final`, of the whole turn, with its cost when the tool reports it.
   */
  | {
      readonly kind: "usage";
      readonly usage: AiTokenUsage;
      readonly final: boolean;
      readonly messageId?: string;
      readonly costUsd?: number;
      readonly model?: string;
    }
  /** How much of each usage window of the plan the account has used. */
  | { readonly kind: "plan-usage"; readonly windows: readonly AiPlanWindow[] }
  /** The end of the turn; `error` when it failed. */
  | { readonly kind: "done"; readonly error?: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJsonLine = (line: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(line) as unknown;

    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** The usage of an Anthropic message: input, output and cache tokens, apart. */
export const parseAnthropicUsage = (usage: unknown): AiTokenUsage | undefined =>
  isRecord(usage)
    ? {
        input: count(usage.input_tokens),
        output: count(usage.output_tokens),
        cacheRead: count(usage.cache_read_input_tokens),
        cacheWrite: count(usage.cache_creation_input_tokens),
      }
    : undefined;

/**
 * Claude Code's `rate_limit_event`: the utilization of each window of the plan the account is
 * signed in to (`five_hour`, `seven_day`), from 0 to 1, with when it resets in epoch seconds.
 */
export function parseClaudeRateLimits(event: Record<string, unknown>): AiPlanWindow[] {
  const info = isRecord(event.rate_limit_info) ? event.rate_limit_info : {};
  const windows = isRecord(info.unifiedWindows) ? info.unifiedWindows : {};
  const parsed = Object.entries(windows).flatMap(([window, value]): AiPlanWindow[] =>
    isRecord(value) && typeof value.utilization === "number"
      ? [
          {
            window,
            utilization: value.utilization,
            ...(typeof value.resetsAt === "number" ? { resetsAt: value.resetsAt * 1000 } : {}),
          },
        ]
      : [],
  );

  if (parsed.length === 0 && typeof info.rateLimitType === "string" && typeof info.utilization === "number") {
    return [
      {
        window: info.rateLimitType,
        utilization: info.utilization,
        ...(typeof info.resetsAt === "number" ? { resetsAt: info.resetsAt * 1000 } : {}),
      },
    ];
  }

  return parsed;
}

// The MCP server is named "freelens", so Claude Code calls its tools mcp__freelens__<tool>.
const stripMcpPrefix = (name: string) => name.replace(/^mcp__freelens__/, "");

/** The events of one line of `claude -p --output-format stream-json --verbose`. */
export function parseClaudeStreamLine(line: string): AiCliEvent[] {
  const event = parseJsonLine(line);

  if (!event) {
    return [];
  }

  switch (event.type) {
    case "system":
      return event.subtype === "init" && typeof event.session_id === "string"
        ? [
            {
              kind: "session",
              sessionId: event.session_id,
              model: typeof event.model === "string" ? event.model : undefined,
            },
          ]
        : [];
    case "assistant":
    case "user": {
      const message = isRecord(event.message) ? event.message : undefined;
      const content = Array.isArray(message?.content) ? message.content : [];
      const usage = event.type === "assistant" ? parseAnthropicUsage(message?.usage) : undefined;
      const usageEvents: AiCliEvent[] = usage
        ? [
            {
              kind: "usage",
              usage,
              final: false,
              messageId: typeof message?.id === "string" ? message.id : undefined,
              model: typeof message?.model === "string" ? message.model : undefined,
            },
          ]
        : [];

      return [
        ...usageEvents,
        ...content.flatMap((block): AiCliEvent[] => {
          if (!isRecord(block)) {
            return [];
          }

          if (event.type === "assistant" && block.type === "text" && typeof block.text === "string" && block.text) {
            return [{ kind: "text", text: block.text }];
          }

          if (event.type === "assistant" && block.type === "tool_use" && typeof block.name === "string") {
            return [
              { kind: "tool-call", id: String(block.id ?? ""), name: stripMcpPrefix(block.name), args: block.input },
            ];
          }

          if (event.type === "user" && block.type === "tool_result") {
            return [{ kind: "tool-result", id: String(block.tool_use_id ?? ""), isError: block.is_error === true }];
          }

          return [];
        }),
      ];
    }
    case "rate_limit_event": {
      const windows = parseClaudeRateLimits(event);

      return windows.length ? [{ kind: "plan-usage", windows }] : [];
    }
    case "result": {
      const usage = parseAnthropicUsage(event.usage);
      const costUsd = typeof event.total_cost_usd === "number" ? event.total_cost_usd : undefined;

      return [
        ...(usage
          ? [{ kind: "usage" as const, usage, final: true, ...(costUsd !== undefined ? { costUsd } : {}) }]
          : []),
        event.is_error === true || (typeof event.subtype === "string" && event.subtype !== "success")
          ? {
              kind: "done",
              error: typeof event.result === "string" && event.result ? event.result : String(event.subtype),
            }
          : { kind: "done" },
      ];
    }
    default:
      return [];
  }
}

/**
 * The usage of an OpenAI response: `input_tokens` or `prompt_tokens` include the cached ones,
 * which are counted apart here.
 */
export const parseOpenAiUsage = (usage: unknown): AiTokenUsage | undefined => {
  if (!isRecord(usage)) {
    return undefined;
  }

  const input = count(usage.input_tokens ?? usage.prompt_tokens);
  const details = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const cached = Math.min(input, count(usage.cached_input_tokens ?? details.cached_tokens));

  return {
    input: input - cached,
    output: count(usage.output_tokens ?? usage.completion_tokens),
    cacheRead: cached,
    cacheWrite: count(usage.cache_write_input_tokens),
  };
};

/** The events of one line of `codex exec --json`. */
export function parseCodexStreamLine(line: string): AiCliEvent[] {
  const event = parseJsonLine(line);

  if (!event) {
    return [];
  }

  switch (event.type) {
    case "thread.started":
      return typeof event.thread_id === "string" ? [{ kind: "session", sessionId: event.thread_id }] : [];
    case "item.started":
    case "item.completed": {
      const item = isRecord(event.item) ? event.item : undefined;

      if (!item) {
        return [];
      }

      const id = String(item.id ?? "");

      // The final answer is "agent_message" in some versions and "assistant_message" in others.
      if (
        event.type === "item.completed" &&
        (item.type === "agent_message" || item.type === "assistant_message") &&
        typeof item.text === "string"
      ) {
        return item.text ? [{ kind: "text", text: item.text }] : [];
      }

      if (item.type === "mcp_tool_call") {
        const name = stripMcpPrefix(String(item.tool ?? item.name ?? ""));

        return event.type === "item.started"
          ? [{ kind: "tool-call", id, name, args: item.arguments }]
          : [{ kind: "tool-result", id, isError: item.status === "failed" || isRecord(item.error) }];
      }

      if (item.type === "error" && event.type === "item.completed") {
        return [{ kind: "text", text: `Codex: ${String(item.message ?? "error")}` }];
      }

      return [];
    }
    case "turn.completed": {
      const usage = parseOpenAiUsage(event.usage);

      return [...(usage ? [{ kind: "usage" as const, usage, final: true }] : []), { kind: "done" }];
    }
    case "turn.failed": {
      const error = isRecord(event.error) ? event.error.message : event.error;

      return [{ kind: "done", error: typeof error === "string" ? error : "The turn failed" }];
    }
    // Not necessarily the end: Codex reports retries this way too. A failed turn ends with turn.failed.
    case "error":
      return [{ kind: "text", text: `Codex: ${typeof event.message === "string" ? event.message : "error"}` }];
    default:
      return [];
  }
}
