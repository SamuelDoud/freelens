/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { toJsonLines, toOtlpLogs } from "./export";
import { testRecord } from "./test-records";

const attributesOf = (logRecord: { attributes: { key: string; value: unknown }[] }) =>
  Object.fromEntries(logRecord.attributes.map(({ key, value }) => [key, value]));

describe("exporting change records", () => {
  it("writes one record per line", () => {
    const text = toJsonLines([testRecord({ id: "a" }), testRecord({ id: "b" })]);

    expect(text.split("\n")).toHaveLength(3);
    expect(JSON.parse(text.split("\n")[1]).id).toBe("b");
    expect(toJsonLines([])).toBe("");
  });

  it("names an agent's change with the GenAI semantic conventions beside the Freelens attributes", () => {
    const [agentRecord, userRecord] = toOtlpLogs(
      [
        testRecord({
          via: {
            kind: "agent",
            provider: "claude",
            agent: "Claude Code",
            model: "haiku",
            chatId: "chat-1",
            tool: "scale_workload",
          },
        }),
        testRecord(),
      ],
      { clusterName: "prod", freelensVersion: "2.9.0" },
    ).resourceLogs[0].scopeLogs[0].logRecords;

    expect(attributesOf(agentRecord)).toMatchObject({
      "gen_ai.operation.name": { stringValue: "execute_tool" },
      "gen_ai.agent.name": { stringValue: "Claude Code" },
      "gen_ai.provider.name": { stringValue: "anthropic" },
      "gen_ai.request.model": { stringValue: "haiku" },
      "gen_ai.conversation.id": { stringValue: "chat-1" },
      "gen_ai.tool.name": { stringValue: "scale_workload" },
      "freelens.change.agent.model": { stringValue: "haiku" },
    });
    expect(Object.keys(attributesOf(userRecord)).filter((key) => key.startsWith("gen_ai."))).toEqual([]);
  });

  it("leaves out the provider of an agent the conventions do not name", () => {
    const [record] = toOtlpLogs([testRecord({ via: { kind: "agent", provider: "muse", agent: "Muse" } })], {
      clusterName: "prod",
      freelensVersion: "2.9.0",
    }).resourceLogs[0].scopeLogs[0].logRecords;

    expect(attributesOf(record)).not.toHaveProperty("gen_ai.provider.name");
  });

  it("writes an OTLP/JSON logs request", () => {
    const record = testRecord({
      via: { kind: "agent", provider: "claude", model: "opus", chatId: "chat-1" },
      approvedBy: "sam@corp",
      approvedAt: "2026-01-02T03:04:05.500Z",
    });
    const otlp = toOtlpLogs([record, testRecord({ outcome: { result: "failed", message: "denied" } })], {
      clusterName: "prod",
      freelensVersion: "2.8.0",
    });
    const [resourceLogs] = otlp.resourceLogs;
    const [scopeLogs] = resourceLogs.scopeLogs;
    const [logRecord, failed] = scopeLogs.logRecords;

    expect(attributesOf(resourceLogs.resource)).toEqual({
      "service.name": { stringValue: "freelens" },
      "service.version": { stringValue: "2.8.0" },
      "k8s.cluster.name": { stringValue: "prod" },
    });
    expect(scopeLogs.scope).toEqual({ name: "freelens.app/change-records", version: "2.8.0" });
    expect(logRecord).toMatchObject({
      timeUnixNano: "1767323045000000000",
      observedTimeUnixNano: "1767323046000000000",
      severityNumber: 9,
      severityText: "INFO",
      body: { stringValue: record.summary },
    });
    expect(attributesOf(logRecord)).toMatchObject({
      "freelens.change.id": { stringValue: record.id },
      "freelens.change.via": { stringValue: "agent" },
      "freelens.change.agent.provider": { stringValue: "claude" },
      "freelens.change.agent.model": { stringValue: "opus" },
      "freelens.change.approved_by": { stringValue: "sam@corp" },
      "user.name": { stringValue: "sam@corp" },
      "freelens.change.actor.groups": { arrayValue: { values: [{ stringValue: "devs" }] } },
      "k8s.namespace.name": { stringValue: "shop" },
      "k8s.deployment.name": { stringValue: "web" },
    });
    expect(failed).toMatchObject({ severityNumber: 13, severityText: "WARN" });
  });

  it("names a Namespace target's namespace", () => {
    const record = testRecord({ target: { apiVersion: "v1", kind: "Namespace", name: "shop" } });
    const [logRecord] = toOtlpLogs([record], { clusterName: "c", freelensVersion: "1" }).resourceLogs[0].scopeLogs[0]
      .logRecords;

    expect(attributesOf(logRecord)["k8s.namespace.name"]).toEqual({ stringValue: "shop" });
  });
});
