/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { wrapClusterData } from "../../ai-chat/common/cluster-data";
import { describeTarget } from "../common/change-record";
import { describeDryRun, describeLock } from "../common/describe";
import { holderVia } from "./change-pipeline";

import type { ChangeActor, ChangeTarget, ChangeVia } from "../common/change-record";
import type { LockHolder } from "../common/locks";
import type { ChangePipeline, ChangeRequest, PreparedChange } from "./change-pipeline";

/** What the approval of an agent's change shows the user. */
export interface AgentChangeDetails {
  readonly dryRun: PreparedChange["dryRun"];
  readonly dryRunText: string;
  readonly diff?: string;
  readonly locks?: readonly string[];
  readonly conflict?: string;
}

export interface AgentApproval {
  readonly approved: boolean;
  /** False when the chat allows changes without asking for each one. */
  readonly asked: boolean;
  readonly decidedAt?: string;
  /** The agent's turn was stopped: nothing is changed, whatever was decided. */
  readonly stopped?: boolean;
}

export interface AgentChangeDependencies {
  readonly pipeline: Pick<ChangePipeline, "prepare" | "commit" | "cancel" | "recordConflict">;
  readonly actor: () => Promise<ChangeActor>;
  readonly host: () => Promise<string>;
  readonly holdLock: (target: ChangeTarget, holder: LockHolder) => Promise<() => Promise<void>>;
  /**
   * Asks the user in the chat. `force` asks even when the chat allows changes without asking:
   * when the user said to go ahead despite someone else's lock.
   */
  readonly approve: (description: string, details: AgentChangeDetails, force: boolean) => Promise<AgentApproval>;
}

export interface AgentChangeResult {
  readonly ok: boolean;
  /** What the model reads. */
  readonly text: string;
}

const maxDiffForModel = 4000;

const detailsOf = (prepared: PreparedChange): AgentChangeDetails => ({
  dryRun: prepared.dryRun,
  dryRunText: describeDryRun(prepared.dryRun),
  ...(prepared.diff ? { diff: prepared.diff } : {}),
  ...(prepared.locks.length ? { locks: prepared.locks.map(describeLock) } : {}),
  ...(prepared.conflict
    ? {
        conflict: `${describeTarget(prepared.request.target)} changed since it was read (version ${
          prepared.conflict.seenResourceVersion ?? "?"
        } → ${prepared.conflict.currentResourceVersion ?? "?"})`,
      }
    : {}),
});

// What the model reads of a lock, a denial or a newer version quotes people and webhooks, not Freelens.
const asData = (text: string, source: string) => wrapClusterData(text, source);

const clip = (text: string) =>
  text.length > maxDiffForModel ? `${text.slice(0, maxDiffForModel)}\n… (the rest of the diff cut)` : text;

/**
 * An AI agent's change through the change pipeline. The agent never goes past a lock on its own: it
 * gets the lock back and has to ask the user. A denied dry run goes back to it, so that it can
 * adjust the change. The user approves the change with its dry run and diff in front of them, and a
 * change that meets a newer version of the object than the one approved is not made: the agent
 * gets what changed, and proposes again.
 */
export const runAgentChange = async (
  dependencies: AgentChangeDependencies,
  request: ChangeRequest & { readonly via: ChangeVia },
  options: { readonly overrideLock: boolean },
): Promise<AgentChangeResult> => {
  const { pipeline } = dependencies;
  const [actor, host] = await Promise.all([dependencies.actor(), dependencies.host()]);
  const holder: LockHolder = {
    user: actor.username,
    via: holderVia(request.via),
    host,
    chatId: request.via.chatId,
  };
  // While the agent acts on the object, from its dry run to its write, others see a short lock.
  const release = request.objectPath
    ? await dependencies.holdLock(request.target, holder).catch(() => async () => {})
    : async () => {};

  try {
    const prepared = await pipeline.prepare(request);

    if (prepared.locksUnknown !== undefined && !options.overrideLock) {
      await pipeline.cancel(prepared, "Stopped: the locks of the object could not be checked");

      return {
        ok: false,
        text: `Not changed, Freelens could not check whether the object is locked:\n${asData(prepared.locksUnknown, "lock check")}\nDo not go ahead on your own: tell the user the locks could not be checked, and ask whether to change it anyway. Only if the user agrees, call this tool again with overrideLock: true.`,
      };
    }

    if (prepared.locks.length > 0 && !options.overrideLock) {
      await pipeline.cancel(prepared, "Stopped: the object is locked by someone else");

      return {
        ok: false,
        text: `Not changed, the object is locked:\n${asData(prepared.locks.map(describeLock).join("; "), "lock")}\nDo not go ahead on your own: tell the user who holds the lock and why, and ask whether to change it anyway. Only if the user agrees, call this tool again with overrideLock: true.`,
      };
    }

    if (prepared.dryRun.result === "denied") {
      await pipeline.commit(prepared);

      return {
        ok: false,
        text: `Not changed: the API server denied the change in a dry run:\n${asData(prepared.dryRun.message ?? "no reason given", "dry run denial")}\nAdjust the change to what the cluster's policies allow, or tell the user.`,
      };
    }

    const details = detailsOf(prepared);
    const decision = await dependencies.approve(
      request.summary,
      details,
      prepared.locks.length > 0 || prepared.locksUnknown !== undefined,
    );

    if (decision.stopped) {
      await pipeline.cancel(prepared, "Stopped: the agent was stopped");

      return { ok: false, text: `Not changed: the user stopped the agent. ${request.summary}` };
    }

    if (!decision.approved) {
      await pipeline.cancel(prepared, "Rejected by the user");

      return { ok: false, text: `The user rejected the change: ${request.summary}` };
    }

    const approval = {
      approvedBy: actor.username,
      approvedAt: decision.decidedAt ?? new Date().toISOString(),
      approval: decision.asked ? ("asked" as const) : ("allowed-in-chat" as const),
    };
    let result = await pipeline.commit(prepared, approval);
    let latest: PreparedChange | undefined;

    if (result.conflict) {
      const prepareAgain = () =>
        pipeline.prepare({ ...request, seenResourceVersion: prepared.resourceVersion }, prepared);

      latest = await prepareAgain();

      // Only the status changed (a rollout went on, say): what the user approved still holds.
      if (
        !latest.conflict &&
        latest.locks.length === 0 &&
        latest.locksUnknown === undefined &&
        latest.dryRun.result === prepared.dryRun.result
      ) {
        result = await pipeline.commit(latest, approval);

        if (result.conflict) {
          latest = await prepareAgain();
        }
      }
    }

    if (result.conflict && latest) {
      await pipeline.recordConflict(prepared, result.conflict.message, {
        approvedBy: actor.username,
        approval: approval.approval,
      });

      return {
        ok: false,
        text: [
          `Not changed: ${describeTarget(request.target)} changed after the change was approved (version ${
            prepared.resourceVersion ?? "?"
          } → ${latest.before?.metadata?.resourceVersion ?? "?"}).`,
          latest.conflict?.changedSinceSeen
            ? `What changed meanwhile:\n${asData(clip(latest.conflict.changedSinceSeen), "diff")}`
            : "",
          "Read the object again, and propose the change again if it is still needed.",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    }

    if (result.outcome.result !== "succeeded") {
      return {
        ok: false,
        text: `The change failed:\n${asData(result.outcome.message ?? result.outcome.result, "API error")}`,
      };
    }

    return {
      ok: true,
      text: [
        `Done: ${request.summary}.`,
        describeDryRun(prepared.dryRun),
        result.outcome.resourceVersion ? `New resourceVersion: ${result.outcome.resourceVersion}.` : "",
        `Change record ${result.record.id}.`,
      ]
        .filter(Boolean)
        .join(" "),
    };
  } finally {
    await release();
  }
};
