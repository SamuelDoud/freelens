/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { runOpenAiTurn, shortenOldToolResults } from "./openai-agent";
import { getAvailableAiTools } from "./tools";

import type { OpenAiMessage } from "./openai-agent";

describe("runOpenAiTurn", () => {
  it("runs the tool calls the model asks for until it answers", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: "<think>let me look</think>",
              tool_calls: [
                { id: "c1", type: "function", function: { name: "list_resources", arguments: '{"kind":"Pod"}' } },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({ choices: [{ message: { content: "Two pods are failing." } }] });
    const execute = vi.fn().mockResolvedValue({ ok: true, text: "2 Pods" });
    const onText = vi.fn();
    const history: OpenAiMessage[] = [];

    await runOpenAiTurn(
      { systemPrompt: "sys", history, prompt: "what fails?", model: "muse", effort: "high" },
      { post, execute, onText, tools: () => getAvailableAiTools(false), isStopped: () => false },
    );

    expect(execute).toHaveBeenCalledWith("list_resources", { kind: "Pod" });
    expect(onText.mock.calls).toEqual([["Two pods are failing."]]);
    expect(history.map((message) => message.role)).toEqual(["user", "assistant", "tool", "assistant"]);

    const firstRequest = post.mock.calls[0][0];

    expect(firstRequest.model).toBe("muse");
    expect(firstRequest.reasoning_effort).toBe("high");
    expect(firstRequest.messages[0]).toEqual({ role: "system", content: "sys" });
    expect(firstRequest.tools.map((tool: { function: { name: string } }) => tool.function.name)).not.toContain(
      "delete_resource",
    );
  });

  it("answers the calls of a reply that arrived after the stop with an error, without running them", async () => {
    let stopped = false;
    const post = vi.fn().mockImplementationOnce(async () => {
      stopped = true;

      return {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "scale_workload", arguments: "{}" } },
                { id: "c2", type: "function", function: { name: "scale_workload", arguments: "{}" } },
              ],
            },
          },
        ],
      };
    });
    const execute = vi.fn();
    const history: OpenAiMessage[] = [];

    await runOpenAiTurn(
      { systemPrompt: "sys", history, prompt: "scale", model: "m", effort: "" },
      { post, execute, onText: () => {}, tools: () => [], isStopped: () => stopped },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(history.filter((message) => message.role === "tool")).toEqual([
      { role: "tool", tool_call_id: "c1", content: "Error: Stopped by the user." },
      { role: "tool", tool_call_id: "c2", content: "Error: Stopped by the user." },
    ]);
  });

  it("answers invalid tool arguments with an error instead of running the tool", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ id: "c1", type: "function", function: { name: "get_events", arguments: "{oops" } }],
            },
          },
        ],
      })
      .mockResolvedValueOnce({ choices: [{ message: { content: "Sorry." } }] });
    const execute = vi.fn();
    const history: OpenAiMessage[] = [];

    await runOpenAiTurn(
      { systemPrompt: "sys", history, prompt: "events?", model: "", effort: "" },
      { post, execute, onText: () => {}, tools: () => [], isStopped: () => false },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(history[2]).toEqual({
      role: "tool",
      tool_call_id: "c1",
      content: "Error: The arguments were not valid JSON.",
    });
  });

  it("fails when the server gives no message", async () => {
    await expect(
      runOpenAiTurn(
        { systemPrompt: "", history: [], prompt: "hi", model: "", effort: "" },
        {
          post: async () => ({ error: "model not loaded" }),
          execute: vi.fn(),
          onText: () => {},
          tools: () => [],
          isStopped: () => false,
        },
      ),
    ).rejects.toThrow(/model not loaded/);
  });
});

describe("shortenOldToolResults", () => {
  const exchange = (id: string, size: number): OpenAiMessage[] => [
    { role: "user", content: `question ${id}` },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name: "t", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: id, content: `${id}:`.padEnd(size, "x") },
    { role: "assistant", content: `answer ${id}` },
  ];

  it("shortens the oldest tool results past the budget and leaves the latest turn whole", () => {
    const history = [...exchange("a", 5000), ...exchange("b", 5000), ...exchange("c", 5000)];
    const latest = structuredClone(history.slice(8));

    shortenOldToolResults(history, 8000);

    const results = history.filter((message) => message.role === "tool").map((message) => message.content);

    expect(results[0]).toMatch(/^a:x+\n… \(shortened: \d+ more characters/);
    expect(results[0].length).toBeLessThan(600);
    expect(results[2]).toHaveLength(5000);
    expect(history.slice(8)).toEqual(latest);
    expect(history.filter((message) => message.role !== "tool").map((message) => message.content)).toContain(
      "answer a",
    );
  });

  it("changes nothing under the budget", () => {
    const history = [...exchange("a", 500), ...exchange("b", 500)];
    const before = structuredClone(history);

    shortenOldToolResults(history, 100_000);

    expect(history).toEqual(before);
  });
});
