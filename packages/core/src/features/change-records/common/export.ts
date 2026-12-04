/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ChangeRecord } from "./change-record";

export type ChangeExportFormat = "jsonl" | "otlp";

/** One record per line, as the log keeps them. */
export const toJsonLines = (records: readonly ChangeRecord[]) =>
  records.map((record) => JSON.stringify(record)).join("\n") + (records.length ? "\n" : "");

type OtlpValue = { stringValue: string } | { arrayValue: { values: { stringValue: string }[] } };

interface OtlpAttribute {
  readonly key: string;
  readonly value: OtlpValue;
}

const attribute = (key: string, value: string | readonly string[] | undefined): OtlpAttribute[] => {
  if (value === undefined || value === "") {
    return [];
  }

  return [
    {
      key,
      value:
        typeof value === "string"
          ? { stringValue: value }
          : { arrayValue: { values: value.map((item) => ({ stringValue: item })) } },
    },
  ];
};

/** Nanoseconds since the epoch, as the JSON encoding of OTLP writes a 64-bit integer: a string. */
const unixNanos = (time: string) => {
  const milliseconds = Date.parse(time);

  return Number.isFinite(milliseconds) ? `${BigInt(milliseconds) * 1_000_000n}` : "0";
};

// The severity numbers of the OpenTelemetry log data model.
const severityOf = (record: ChangeRecord) =>
  record.outcome.result === "failed" || record.outcome.result === "conflict"
    ? { severityNumber: 13, severityText: "WARN" }
    : { severityNumber: 9, severityText: "INFO" };

/** The semantic-convention attribute of a target's name, for the kinds the conventions name. */
const k8sNameAttributes: Record<string, string> = {
  Pod: "k8s.pod.name",
  Deployment: "k8s.deployment.name",
  StatefulSet: "k8s.statefulset.name",
  DaemonSet: "k8s.daemonset.name",
  ReplicaSet: "k8s.replicaset.name",
  Job: "k8s.job.name",
  CronJob: "k8s.cronjob.name",
  Node: "k8s.node.name",
};

/** The provider names the GenAI semantic conventions know: only the vendors' own agents say them. */
const genAiProviderNames: Record<string, string> = { claude: "anthropic", codex: "openai" };

/** The GenAI semantic-convention attributes of a change an agent made: it executed a tool in a conversation. */
const genAiAttributes = (record: ChangeRecord): OtlpAttribute[] =>
  record.via.kind === "agent"
    ? [
        ...attribute("gen_ai.operation.name", "execute_tool"),
        ...attribute("gen_ai.agent.name", record.via.agent ?? record.via.provider),
        ...attribute("gen_ai.provider.name", genAiProviderNames[record.via.provider ?? ""]),
        ...attribute("gen_ai.request.model", record.via.model),
        ...attribute("gen_ai.conversation.id", record.via.chatId),
        ...attribute("gen_ai.tool.name", record.via.tool),
      ]
    : [];

export interface OtlpExportContext {
  readonly clusterName: string;
  readonly freelensVersion: string;
}

/**
 * The records as an OTLP/JSON logs request (`ExportLogsServiceRequest`), the format an
 * OpenTelemetry collector reads from a file or takes on its HTTP endpoint at /v1/logs.
 */
export const toOtlpLogs = (records: readonly ChangeRecord[], context: OtlpExportContext) => ({
  resourceLogs: [
    {
      resource: {
        attributes: [
          ...attribute("service.name", "freelens"),
          ...attribute("service.version", context.freelensVersion),
          ...attribute("k8s.cluster.name", context.clusterName),
        ],
      },
      scopeLogs: [
        {
          scope: { name: "freelens.app/change-records", version: context.freelensVersion },
          logRecords: records.map((record) => ({
            timeUnixNano: unixNanos(record.startedAt),
            observedTimeUnixNano: unixNanos(record.finishedAt),
            ...severityOf(record),
            eventName: "freelens.change",
            body: { stringValue: record.summary },
            attributes: [
              ...attribute("freelens.change.id", record.id),
              ...attribute("freelens.change.action", record.action),
              ...attribute("freelens.change.outcome", record.outcome.result),
              ...attribute("freelens.change.outcome.message", record.outcome.message),
              ...attribute("freelens.change.dry_run", record.dryRun.result),
              ...attribute("freelens.change.dry_run.message", record.dryRun.message),
              ...attribute("freelens.change.via", record.via.kind),
              ...attribute("freelens.change.agent.provider", record.via.provider),
              ...attribute("freelens.change.agent.model", record.via.model),
              ...attribute("freelens.change.agent.chat_id", record.via.chatId),
              ...genAiAttributes(record),
              ...attribute("freelens.change.approved_by", record.approvedBy),
              ...attribute("freelens.change.approved_at", record.approvedAt),
              ...attribute("freelens.change.diff", record.diff),
              ...attribute("user.name", record.actor.username),
              ...attribute("freelens.change.actor.source", record.actor.source),
              ...attribute("freelens.change.actor.groups", record.actor.groups),
              ...attribute("k8s.object.api_version", record.target.apiVersion),
              ...attribute("k8s.object.kind", record.target.kind),
              ...attribute("k8s.object.name", record.target.name),
              ...attribute("k8s.object.uid", record.target.uid),
              ...attribute(
                "k8s.namespace.name",
                record.target.kind === "Namespace" ? record.target.name : record.target.namespace,
              ),
              ...(k8sNameAttributes[record.target.kind]
                ? attribute(k8sNameAttributes[record.target.kind], record.target.name)
                : []),
              ...attribute("freelens.change.resource_version", record.outcome.resourceVersion),
            ],
          })),
        },
      ],
    },
  ],
});
