/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { aiProviderLabels } from "../../ai-chat/common/providers";

import type { AiProviderId } from "../../ai-chat/common/providers";

/** What a change did to its target. */
export type ChangeAction =
  | "create"
  | "apply"
  | "edit"
  | "patch"
  | "scale"
  | "restart"
  | "delete"
  | "cordon"
  | "uncordon"
  | "drain"
  | "rollback"
  | "trigger"
  | "suspend"
  | "resume"
  | "helm-install"
  | "helm-upgrade"
  | "helm-rollback"
  | "helm-uninstall";

export interface ChangeTarget {
  readonly apiVersion: string;
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
  readonly uid?: string;
}

/** Who made the change: the user in the UI, or an AI agent of a chat that the user let change things. */
export interface ChangeVia {
  readonly kind: "user" | "agent";
  /** The backend of the chat: claude, codex, muse, openai. */
  readonly provider?: string;
  readonly model?: string;
  /** The chat the agent proposed the change in; the session of its conversation. */
  readonly chatId?: string;
  /** The agent as a person reads it, "Claude Code". */
  readonly agent?: string;
  /** The Freelens tool the agent called, "scale_workload". */
  readonly tool?: string;
}

/** The Kubernetes identity the change was made with, as the API server sees it when it could say. */
export interface ChangeActor {
  readonly username: string;
  readonly groups?: readonly string[];
  /** `kubeconfig` when the API server could not say, and the name is the kubeconfig's user. */
  readonly source: "api-server" | "kubeconfig";
}

export type DryRunResultKind = "allowed" | "denied" | "unavailable" | "skipped";

export interface ChangeDryRun {
  readonly result: DryRunResultKind;
  readonly message?: string;
}

export type ChangeOutcomeKind = "succeeded" | "failed" | "conflict" | "cancelled";

export interface ChangeOutcome {
  readonly result: ChangeOutcomeKind;
  readonly message?: string;
  /** The resourceVersion the target has after the change. */
  readonly resourceVersion?: string;
}

/** One change Freelens made, or was asked to make, to a cluster. */
export interface ChangeRecord {
  readonly id: string;
  readonly actor: ChangeActor;
  readonly via: ChangeVia;
  /** Who approved an agent's change, and when; `approval` says whether they were asked for this one. */
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly approval?: "asked" | "allowed-in-chat";
  readonly target: ChangeTarget;
  readonly action: ChangeAction;
  /** One sentence a person reads. */
  readonly summary: string;
  /** A unified diff of the object's YAML, Secret values redacted. */
  readonly diff?: string;
  readonly dryRun: ChangeDryRun;
  readonly outcome: ChangeOutcome;
  readonly startedAt: string;
  readonly finishedAt: string;
  /**
   * The hash of the line before this record in the log on this computer, which makes the log
   * tamper-evident. Set when the record is written there; see `log-chain.ts`.
   */
  readonly prevHash?: string;
}

/** The most characters of a diff that a record keeps. */
export const maxRecordDiffLength = 20_000;

export const truncateDiff = (diff: string, maxLength = maxRecordDiffLength): string => {
  if (diff.length <= maxLength) {
    return diff;
  }

  const cut = diff.lastIndexOf("\n", maxLength);
  const kept = diff.slice(0, cut > 0 ? cut : maxLength);

  return `${kept}\n… (${diff.length - kept.length} more characters of the diff not recorded)`;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

const oneOf = <T extends string>(value: unknown, values: readonly T[], fallback: T): T =>
  values.includes(value as T) ? (value as T) : fallback;

const dryRunResults: readonly DryRunResultKind[] = ["allowed", "denied", "unavailable", "skipped"];
const outcomeResults: readonly ChangeOutcomeKind[] = ["succeeded", "failed", "conflict", "cancelled"];

/**
 * A record read back from a log or a cluster, or undefined when it is not one. A line written by
 * another version of Freelens, or edited by hand, must not break the list that shows it.
 */
export const readChangeRecord = (value: unknown): ChangeRecord | undefined => {
  if (!isObject(value) || typeof value.id !== "string" || !isObject(value.target) || !isObject(value.actor)) {
    return undefined;
  }

  const target = value.target;
  const actor = value.actor;
  const via = isObject(value.via) ? value.via : {};
  const dryRun = isObject(value.dryRun) ? value.dryRun : {};
  const outcome = isObject(value.outcome) ? value.outcome : {};

  if (typeof target.kind !== "string" || typeof target.name !== "string" || typeof actor.username !== "string") {
    return undefined;
  }

  return {
    id: value.id,
    actor: {
      username: actor.username,
      groups: Array.isArray(actor.groups) ? actor.groups.filter((group) => typeof group === "string") : undefined,
      source: actor.source === "kubeconfig" ? "kubeconfig" : "api-server",
    },
    via: {
      kind: via.kind === "agent" ? "agent" : "user",
      provider: optionalString(via.provider),
      model: optionalString(via.model),
      chatId: optionalString(via.chatId),
      agent: optionalString(via.agent),
      tool: optionalString(via.tool),
    },
    approvedBy: optionalString(value.approvedBy),
    approvedAt: optionalString(value.approvedAt),
    approval: value.approval === "asked" || value.approval === "allowed-in-chat" ? value.approval : undefined,
    target: {
      apiVersion: optionalString(target.apiVersion) ?? "",
      kind: target.kind,
      namespace: optionalString(target.namespace),
      name: target.name,
      uid: optionalString(target.uid),
    },
    action: (optionalString(value.action) ?? "patch") as ChangeAction,
    summary: optionalString(value.summary) ?? "",
    diff: optionalString(value.diff),
    dryRun: { result: oneOf(dryRun.result, dryRunResults, "skipped"), message: optionalString(dryRun.message) },
    outcome: {
      result: oneOf(outcome.result, outcomeResults, "failed"),
      message: optionalString(outcome.message),
      resourceVersion: optionalString(outcome.resourceVersion),
    },
    startedAt: optionalString(value.startedAt) ?? "",
    finishedAt: optionalString(value.finishedAt) ?? optionalString(value.startedAt) ?? "",
    prevHash: optionalString(value.prevHash),
  };
};

/** "Deployment changes-demo/web", "Node worker-1". */
export const describeTarget = (target: Pick<ChangeTarget, "kind" | "namespace" | "name">) =>
  `${target.kind} ${target.namespace ? `${target.namespace}/` : ""}${target.name}`;

/** "Claude Code (opus)" for an agent, "the user" otherwise. */
/** The agent of a backend as a person reads it. */
export const agentLabel = (provider: string | undefined): string | undefined =>
  provider === undefined ? undefined : (aiProviderLabels[provider as AiProviderId] ?? provider);

export const describeVia = (via: ChangeVia): string => {
  if (via.kind === "user") {
    return "user";
  }

  return [via.agent ?? via.provider ?? "agent", via.model ? `(${via.model})` : ""].filter(Boolean).join(" ");
};

/** Whether a record is about this object: by uid when both have one, by kind, namespace and name otherwise. */
export const recordIsAbout = (
  record: ChangeRecord,
  object: { readonly kind: string; readonly namespace?: string; readonly name: string; readonly uid?: string },
) => {
  if (record.target.uid && object.uid) {
    return record.target.uid === object.uid;
  }

  return (
    record.target.kind === object.kind &&
    record.target.name === object.name &&
    (record.target.namespace ?? "") === (object.namespace ?? "")
  );
};

export interface ChangeRecordFilter {
  readonly via?: "user" | "agent";
  readonly kind?: string;
  /** None means every namespace. */
  readonly namespaces?: readonly string[];
  readonly outcome?: ChangeOutcomeKind;
  /** Matches the summary, the actor and the target's name. */
  readonly text?: string;
}

export const matchesChangeRecordFilter = (record: ChangeRecord, filter: ChangeRecordFilter) => {
  const text = filter.text?.trim().toLowerCase();

  return (
    (!filter.via || record.via.kind === filter.via) &&
    (!filter.kind || record.target.kind === filter.kind) &&
    (!filter.namespaces?.length || filter.namespaces.includes(record.target.namespace ?? "")) &&
    (!filter.outcome || record.outcome.result === filter.outcome) &&
    (!text ||
      [record.summary, record.actor.username, record.target.name, record.via.provider ?? "", record.via.model ?? ""]
        .join("\n")
        .toLowerCase()
        .includes(text))
  );
};

/** Newest first, by when they started. */
export const byNewestFirst = (left: ChangeRecord, right: ChangeRecord) =>
  right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id);
