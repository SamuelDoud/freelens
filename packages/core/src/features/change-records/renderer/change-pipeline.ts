/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { agentLabel, truncateDiff } from "../common/change-record";
import { blockingLocks, impliedOwners } from "../common/locks";
import { objectDiff } from "../common/object-diff";
import { toKubeRequestError } from "./kube-access";

import type {
  ChangeAction,
  ChangeActor,
  ChangeDryRun,
  ChangeOutcome,
  ChangeRecord,
  ChangeTarget,
  ChangeVia,
} from "../common/change-record";
import type { Lock, LockHolder } from "../common/locks";
import type { KubeAccess, KubeRequest, KubeRequestError, RawObject } from "./kube-access";

export type PatchType = "merge" | "strategic" | "json" | "apply";

export const patchContentTypes: Record<PatchType, string> = {
  merge: "application/merge-patch+json",
  strategic: "application/strategic-merge-patch+json",
  json: "application/json-patch+json",
  apply: "application/apply-patch+yaml",
};

/** The DeleteOptions of a DELETE; the ones the pipeline does not know are sent as they are. */
export interface ChangeDeleteOptions {
  readonly propagationPolicy?: string;
  readonly gracePeriodSeconds?: number;
  /** What the caller demands of the object. It is never replaced by a newer version. */
  readonly preconditions?: { readonly uid?: string; readonly resourceVersion?: string };
  readonly [option: string]: unknown;
}

/** One request of a change. The first of a change is the one its diff and precondition are about. */
export type ChangeWrite =
  | { readonly method: "PATCH"; readonly path: string; readonly patchType: PatchType; readonly body: unknown }
  | { readonly method: "PUT"; readonly path: string; readonly body: RawObject }
  | { readonly method: "POST"; readonly path: string; readonly body: RawObject }
  | {
      readonly method: "DELETE";
      readonly path: string;
      readonly query?: Record<string, unknown>;
      readonly options?: ChangeDeleteOptions;
      /** The path is of a list: it deletes every object that the selectors in the query match. */
      readonly collection?: boolean;
    }
  | {
      /** A change made another way than by one request, helm say: `perform(true)` is its dry run. */
      readonly method: "CUSTOM";
      readonly perform: (dryRun: boolean) => Promise<RawObject | undefined>;
      readonly supportsDryRun: boolean;
    };

export interface ChangeRequest {
  readonly action: ChangeAction;
  readonly target: ChangeTarget;
  /** The path of the target object; none for an object that a change creates. */
  readonly objectPath?: string;
  readonly summary: string;
  readonly via?: ChangeVia;
  readonly writes: readonly ChangeWrite[];
  /** The resourceVersion of the object as the user or agent saw it; the current one when not given. */
  readonly seenResourceVersion?: string;
  /** Leaves the first write without a resourceVersion precondition: for writes that must not have one. */
  readonly noPrecondition?: boolean;
  /** The object as the user or agent saw it, to tell them what changed since when it did. */
  readonly seen?: unknown;
}

/** The object changed between when it was seen and the write. */
export interface ChangeConflict {
  readonly message: string;
  readonly seenResourceVersion?: string;
  readonly currentResourceVersion?: string;
  /** What changed in the meantime, when the version that was seen is known. */
  readonly changedSinceSeen?: string;
}

/** A change, checked and tried in a dry run, for the user or the agent to approve. */
export interface PreparedChange {
  readonly id: string;
  readonly request: ChangeRequest;
  readonly startedAt: string;
  /** The object as it is now, before the change. */
  readonly current?: RawObject;
  /** The diff base of the first write: the object, or the subresource it writes. */
  readonly before?: RawObject;
  readonly resourceVersion?: string;
  readonly owners: readonly { readonly kind: string; readonly name: string }[];
  /** The live locks of others that cover the target. */
  readonly locks: readonly Lock[];
  /** Why the locks could not be read, when they could not: the change then asks as it does under a lock. */
  readonly locksUnknown?: string;
  readonly dryRun: ChangeDryRun;
  /** What the change does, as the dry run says: a unified diff, Secret values redacted. */
  readonly diff: string;
  /** Set when the object changed since it was seen: the preview shows the change on top of the new version. */
  readonly conflict?: ChangeConflict;
}

export interface ChangeApproval {
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly approval?: ChangeRecord["approval"];
}

/** What to ask the user: false or undefined to stop, an approval to go ahead. */
export type ConfirmChange = (prepared: PreparedChange) => Promise<ChangeApproval | boolean | undefined>;

export interface ChangeRunResult {
  readonly outcome: ChangeOutcome;
  readonly record: ChangeRecord;
  readonly prepared: PreparedChange;
  /** What the API server returned for the first write. */
  readonly result?: RawObject;
}

export interface ChangeRecorder {
  /** Keeps the record locally, and in the cluster when the cluster records changes. */
  (record: ChangeRecord, details: { readonly wrote: boolean }): Promise<void>;
}

export interface ChangePipelineDependencies {
  readonly kube: KubeAccess;
  readonly actor: () => Promise<ChangeActor>;
  readonly host: () => Promise<string>;
  /** The locks that may cover the target; rejects when they cannot be read. */
  readonly locks: (target: ChangeTarget) => Promise<readonly Lock[]>;
  readonly holdLock: (target: ChangeTarget, holder: LockHolder) => Promise<() => Promise<void>>;
  readonly record: ChangeRecorder;
  /**
   * Asks the user about a change that has no confirmation of its own when something needs their
   * say: someone else's lock, or the object changed since it was seen.
   */
  readonly ask: ConfirmChange;
  readonly now: () => number;
  readonly newId: () => string;
}

const maxConflictRetries = 3;

const userVia: ChangeVia = { kind: "user" };

/** The provider names the `User-Agent` carries: "claude-code" rather than "claude". */
const agentNames: Record<string, string> = {
  claude: "claude-code",
  codex: "codex",
  muse: "muse",
  openai: "openai",
};

/** What the `User-Agent` of a change's requests says about it. */
export const changeTagOf = (id: string, via: ChangeVia) =>
  [
    `via=${via.kind}`,
    ...(via.kind === "agent" ? [`agent=${agentNames[via.provider ?? ""] ?? via.provider ?? "unknown"}`] : []),
    ...(via.model ? [`model=${via.model}`] : []),
    `record=${id}`,
  ].join("; ");

/** How a lock names who holds it: "user", or the agent. */
export const holderVia = (via: ChangeVia) =>
  via.kind === "user" ? "user" : `${agentNames[via.provider ?? ""] ?? via.provider ?? "agent"}`;

/** The dry-run result of a failed request: denied by admission or validation, or not possible. */
export const classifyDryRunError = (error: KubeRequestError): ChangeDryRun => {
  const message = error.message;

  if (/dry.?run/i.test(message) && /(not support|sideEffects|side effects)/i.test(message)) {
    return { result: "unavailable", message };
  }

  // A PodDisruptionBudget refuses an eviction with 429: a denial, not a server out of breath.
  if (error.code === 429 && /disruption budget/i.test(message)) {
    return { result: "denied", message };
  }

  if (error.code === undefined || error.code >= 500 || error.code === 429) {
    return { result: "unavailable", message };
  }

  return { result: "denied", message };
};

const withPrecondition = (write: ChangeWrite, resourceVersion: string | undefined): ChangeWrite => {
  if (!resourceVersion) {
    return write;
  }

  switch (write.method) {
    case "PATCH": {
      if (write.patchType === "json") {
        const operations = Array.isArray(write.body) ? write.body : [];

        // A `test` operation that fails answers 422 Invalid with no detail, the same as a patch that
        // is wrong. Replacing the resourceVersion makes the API server check it, and answer 409.
        return {
          ...write,
          body: [{ op: "replace", path: "/metadata/resourceVersion", value: resourceVersion }, ...operations],
        };
      }

      const body = (write.body ?? {}) as RawObject;

      return { ...write, body: { ...body, metadata: { ...(body.metadata ?? {}), resourceVersion } } };
    }
    case "PUT":
      return { ...write, body: { ...write.body, metadata: { ...(write.body.metadata ?? {}), resourceVersion } } };
    default:
      return write;
  }
};

const toRequest = (write: ChangeWrite, options: { dryRun: boolean; tag: string; resourceVersion?: string }) => {
  const dryRun = options.dryRun ? { dryRun: "All" } : {};

  switch (write.method) {
    case "PATCH":
      return {
        method: "PATCH",
        path: write.path,
        body: write.body,
        contentType: patchContentTypes[write.patchType],
        query: { ...dryRun, ...(write.patchType === "apply" ? { fieldManager: "freelens", force: true } : {}) },
        changeTag: options.tag,
      } satisfies KubeRequest;
    case "PUT":
    case "POST":
      return { method: write.method, path: write.path, body: write.body, query: dryRun, changeTag: options.tag };
    case "DELETE":
      return {
        method: "DELETE",
        path: write.path,
        // A dry run says so twice. The API server reads the options of a DELETE from its body, and ignores the
        // query: with dryRun in the query alone it deletes the object. It reads the query when there is no body,
        // as behind a gateway that strips the body of a DELETE: with dryRun in the body alone, that deletes it.
        query: { ...(write.query as KubeRequest["query"]), ...dryRun },
        body: {
          kind: "DeleteOptions",
          apiVersion: "v1",
          ...(write.options ?? {}),
          ...(options.dryRun ? { dryRun: ["All"] } : {}),
          ...(options.resourceVersion || write.options?.preconditions
            ? {
                preconditions: {
                  ...(options.resourceVersion ? { resourceVersion: options.resourceVersion } : {}),
                  ...write.options?.preconditions,
                },
              }
            : {}),
        },
        changeTag: options.tag,
      } satisfies KubeRequest;
    default:
      throw new Error("A custom write has no request");
  }
};

/** A list of what a collection delete deletes, by name: the whole objects would fill the record. */
const namesOf = (list: RawObject): RawObject => ({
  kind: list.kind,
  items: ((list.items ?? []) as RawObject[]).map((item) =>
    [item.metadata?.namespace, item.metadata?.name].filter(Boolean).join("/"),
  ),
});

/** What the object is after a write; a Status says nothing about it. */
const afterOf = (result: RawObject | undefined) => (result?.kind === "Status" ? undefined : result);

/** The path the diff of a write compares: the object, or the subresource the write goes to. */
const diffPathOf = (request: ChangeRequest, write: ChangeWrite) => {
  if (write.method === "PATCH" || write.method === "PUT") {
    return write.path;
  }

  return write.method === "DELETE" ? write.path : request.objectPath;
};

/** A diff that cannot be made does not fail the change: the preview says so instead. */
const safeObjectDiff = (before: RawObject | undefined, after: RawObject | undefined) => {
  try {
    return objectDiff(before, after);
  } catch (error) {
    return `(the diff could not be made: ${error instanceof Error ? error.message : String(error)})`;
  }
};

/** Whether the change has something the user has to hear about before it is made. */
export const needsSayOf = (prepared: PreparedChange) =>
  prepared.locks.length > 0 || prepared.locksUnknown !== undefined || prepared.conflict !== undefined;

const nowIso = (now: number) => new Date(now).toISOString();

/** A KubeObject, or anything else, as the plain JSON the API server would send. */
const plain = (object: unknown): RawObject => JSON.parse(JSON.stringify(object));

const withoutStatus = (object: RawObject): RawObject => {
  const { status: _status, ...rest } = object;

  return rest;
};

/**
 * The one way Freelens changes a cluster. A change is first prepared: the object read, the locks of
 * others looked up, the write tried in a dry run and its diff computed. The user, or the agent's
 * approver, decides on that. The change is then made with a resourceVersion precondition: when the
 * object changed in the meantime, it is prepared again and asked about again. Every change is
 * recorded, whatever its outcome.
 */
export class ChangePipeline {
  constructor(private readonly dependencies: ChangePipelineDependencies) {}

  private async get(path: string, query?: Record<string, unknown>): Promise<RawObject | undefined> {
    try {
      return await this.dependencies.kube({
        method: "GET",
        path,
        ...(query ? { query: query as KubeRequest["query"] } : {}),
      });
    } catch (error) {
      const failure = toKubeRequestError(error);

      if (failure.code === 404) {
        return undefined;
      }

      throw failure;
    }
  }

  /** The owners of an object up to its top: a Pod's ReplicaSet and Deployment, a Job's CronJob. */
  private async ownersOf(object: RawObject | undefined) {
    if (!object) {
      return [];
    }

    const owners = impliedOwners(object);
    const namespace = object.metadata?.namespace;

    for (const reference of (object.metadata?.ownerReferences ?? []) as RawObject[]) {
      const path =
        reference.kind === "ReplicaSet"
          ? `/apis/apps/v1/namespaces/${namespace}/replicasets/${reference.name}`
          : reference.kind === "Job"
            ? `/apis/batch/v1/namespaces/${namespace}/jobs/${reference.name}`
            : undefined;

      if (path && namespace) {
        const owner = await this.get(path).catch(() => undefined);

        for (const next of impliedOwners(owner ?? {})) {
          if (!owners.some((known) => known.kind === next.kind && known.name === next.name)) {
            owners.push(next);
          }
        }
      }
    }

    return owners;
  }

  private async me() {
    const [actor, host] = await Promise.all([this.dependencies.actor(), this.dependencies.host()]);

    return { actor, host };
  }

  /** Reads the object, looks for locks and tries the change in a dry run. Changes nothing. */
  async prepare(request: ChangeRequest, previous?: PreparedChange): Promise<PreparedChange> {
    const id = previous?.id ?? this.dependencies.newId();
    const via = request.via ?? userVia;
    const tag = changeTagOf(id, via);
    const [primary] = request.writes;
    const current = request.objectPath ? await this.get(request.objectPath) : undefined;
    const collection =
      primary?.method === "DELETE" && primary.collection
        ? await this.get(primary.path, primary.query).catch(() => undefined)
        : undefined;
    const deletesCollection = primary?.method === "DELETE" && Boolean(primary.collection);
    const diffPath = primary ? diffPathOf(request, primary) : undefined;
    // A POST makes a new object (a Job of a CronJob, an eviction): there is nothing before it.
    const before =
      primary?.method === "POST"
        ? undefined
        : deletesCollection
          ? collection && namesOf(collection)
          : diffPath && diffPath !== request.objectPath
            ? await this.get(diffPath).catch(() => undefined)
            : current;
    const currentResourceVersion: string | undefined = before?.metadata?.resourceVersion;
    const usesPrecondition =
      !request.noPrecondition &&
      primary !== undefined &&
      primary.method !== "POST" &&
      primary.method !== "CUSTOM" &&
      // The API server checks the precondition of a collection delete on each object, not on the list.
      !deletesCollection;
    // Another object has the name now: no version of it is the one the caller asked to delete.
    const ownUid = primary?.method === "DELETE" ? primary.options?.preconditions?.uid : undefined;
    const isAnotherObject = !deletesCollection && ownUid !== undefined && ownUid !== before?.metadata?.uid;
    const seen = usesPrecondition ? (request.seenResourceVersion ?? currentResourceVersion) : undefined;
    let locksUnknown: string | undefined;
    const [owners, locks, me] = await Promise.all([
      this.ownersOf(current),
      this.dependencies.locks(request.target).catch((error) => {
        locksUnknown = toKubeRequestError(error).message;

        return [] as Lock[];
      }),
      this.me(),
    ]);

    // A collection delete is under the locks of every object that it deletes.
    const covered = deletesCollection
      ? [
          request.target,
          ...((collection?.items ?? []) as RawObject[]).map((item) => ({
            kind: request.target.kind,
            namespace: item.metadata?.namespace,
            name: item.metadata?.name,
            owners: impliedOwners(item),
          })),
        ]
      : [{ ...request.target, owners }];
    const holder = { user: me.actor.username, host: me.host };
    const blocking = locks.filter((lock) =>
      covered.some((object) => blockingLocks([lock], object, holder, this.dependencies.now()).length > 0),
    );

    if (deletesCollection && !collection) {
      locksUnknown ??= "the objects it deletes could not be listed";
    }

    const dryRunOnce = async (resourceVersion: string | undefined) => {
      if (!primary) {
        return { dryRun: { result: "skipped" } as ChangeDryRun, after: before };
      }

      if (primary.method === "CUSTOM") {
        if (!primary.supportsDryRun) {
          return { dryRun: { result: "skipped" } as ChangeDryRun, after: undefined };
        }

        try {
          return { dryRun: { result: "allowed" } as ChangeDryRun, after: await primary.perform(true) };
        } catch (error) {
          return { dryRun: classifyDryRunError(toKubeRequestError(error)), after: undefined };
        }
      }

      try {
        const result = await this.dependencies.kube(
          toRequest(withPrecondition(primary, resourceVersion), { dryRun: true, tag, resourceVersion }),
        );

        // The other writes of the change (the evictions of a drain, say) are tried too: any denial counts.
        for (const write of request.writes.slice(1)) {
          if (write.method !== "CUSTOM") {
            await this.dependencies.kube(toRequest(write, { dryRun: true, tag }));
          }
        }

        return { dryRun: { result: "allowed" } as ChangeDryRun, after: afterOf(result) };
      } catch (error) {
        const failure = toKubeRequestError(error);

        if (failure.code === 409 && resourceVersion !== undefined && !isAnotherObject) {
          return { conflict: failure };
        }

        return { dryRun: classifyDryRunError(failure), after: undefined };
      }
    };

    let attempt = await dryRunOnce(seen);
    let conflict: ChangeConflict | undefined;
    // The version the change is made with: the one that was seen, unless it was out of date.
    let resourceVersion = seen;

    // What was seen is not what is there: show the change on top of what is there now. A change of
    // the status alone (a rollout's progress, say) is not one the user has to hear about.
    if ("conflict" in attempt && attempt.conflict) {
      const seenObject = request.seen ? plain(request.seen) : previous?.current;
      const changedSinceSeen =
        seenObject && current ? safeObjectDiff(withoutStatus(seenObject), withoutStatus(current)) : undefined;

      if (changedSinceSeen !== "") {
        conflict = {
          message: attempt.conflict.message,
          seenResourceVersion: seen,
          currentResourceVersion,
          ...(changedSinceSeen ? { changedSinceSeen: truncateDiff(changedSinceSeen, 4000) } : {}),
        };
      }

      resourceVersion = currentResourceVersion;
      attempt = await dryRunOnce(currentResourceVersion);
    }

    if ("conflict" in attempt) {
      // The object changes faster than it can be read: say so rather than loop.
      attempt = {
        dryRun: { result: "unavailable", message: attempt.conflict?.message ?? "The object keeps changing" },
        after: undefined,
      };
    }

    const dryRun = attempt.dryRun as ChangeDryRun;
    const after = attempt.after as RawObject | undefined;
    const isDelete = primary?.method === "DELETE";
    const diff =
      dryRun.result === "allowed" || (isDelete && dryRun.result !== "denied")
        ? safeObjectDiff(before, isDelete ? undefined : after)
        : "";

    return {
      id,
      request: { ...request, via },
      startedAt: previous?.startedAt ?? nowIso(this.dependencies.now()),
      current,
      before,
      resourceVersion: usesPrecondition ? resourceVersion : undefined,
      owners,
      locks: blocking,
      ...(locksUnknown ? { locksUnknown } : {}),
      dryRun,
      diff,
      conflict,
    };
  }

  private async buildRecord(
    prepared: PreparedChange,
    outcome: ChangeOutcome,
    approval: ChangeApproval | undefined,
  ): Promise<ChangeRecord> {
    const { actor } = await this.me();
    const { request } = prepared;
    const target: ChangeTarget = {
      ...request.target,
      uid: request.target.uid ?? prepared.current?.metadata?.uid,
    };

    const via = request.via ?? userVia;
    const finishedAt = nowIso(this.dependencies.now());
    // A change made in the UI is approved by the user who made it, when they went through with it.
    const userApproved = via.kind === "user" && outcome.result !== "cancelled" && !approval?.approvedBy;

    return {
      id: prepared.id,
      actor,
      via: via.kind === "agent" ? { ...via, agent: via.agent ?? agentLabel(via.provider) } : via,
      ...(userApproved ? { approvedBy: actor.username, approvedAt: finishedAt } : {}),
      ...(approval?.approvedBy ? { approvedBy: approval.approvedBy } : {}),
      ...(approval?.approvedAt ? { approvedAt: approval.approvedAt } : {}),
      ...(approval?.approval ? { approval: approval.approval } : {}),
      target,
      action: request.action,
      summary: request.summary,
      ...(prepared.diff ? { diff: truncateDiff(prepared.diff) } : {}),
      dryRun: prepared.dryRun,
      outcome,
      startedAt: prepared.startedAt,
      finishedAt,
    };
  }

  private async finish(
    prepared: PreparedChange,
    outcome: ChangeOutcome,
    approval: ChangeApproval | undefined,
    wrote: boolean,
    result?: RawObject,
  ): Promise<ChangeRunResult> {
    const record = await this.buildRecord(prepared, outcome, approval);

    await this.dependencies.record(record, { wrote }).catch(() => {});

    return { outcome, record, prepared, result };
  }

  /** Records that the user or the approver said no. */
  cancel(prepared: PreparedChange, message = "Cancelled before it was made") {
    return this.finish(prepared, { result: "cancelled", message }, undefined, false);
  }

  /**
   * Makes a prepared change: holds a short lock on the target, sends the writes with the
   * precondition, and records the outcome. A conflict is recorded only when the caller gives up:
   * `run` prepares the change again and asks again. `isCancelled` is asked last, right before the
   * first write is sent: the lock takes requests of its own, and the user may cancel during them.
   */
  async commit(
    prepared: PreparedChange,
    approval?: ChangeApproval,
    isCancelled?: () => boolean,
  ): Promise<ChangeRunResult & { readonly conflict?: KubeRequestError }> {
    const { request } = prepared;
    const via = request.via ?? userVia;
    const tag = changeTagOf(prepared.id, via);

    if (prepared.dryRun.result === "denied") {
      return this.finish(
        prepared,
        { result: "failed", message: `Not made: the dry run was denied: ${prepared.dryRun.message ?? ""}`.trim() },
        approval,
        false,
      );
    }

    const me = await this.me();
    const release = request.objectPath
      ? await this.dependencies
          .holdLock(request.target, {
            user: me.actor.username,
            via: holderVia(via),
            host: me.host,
            chatId: via.chatId,
          })
          .catch(() => async () => {})
      : async () => {};

    try {
      let result: RawObject | undefined;

      if (isCancelled?.()) {
        return await this.cancel(prepared);
      }

      for (const [index, write] of request.writes.entries()) {
        const resourceVersion = index === 0 ? prepared.resourceVersion : undefined;

        try {
          const answer =
            write.method === "CUSTOM"
              ? await write.perform(false)
              : await this.dependencies.kube(
                  toRequest(withPrecondition(write, resourceVersion), { dryRun: false, tag, resourceVersion }),
                );

          if (index === 0) {
            result = answer;
          }
        } catch (error) {
          const failure = toKubeRequestError(error);

          if (index === 0 && failure.code === 409 && resourceVersion !== undefined) {
            return {
              ...(await this.buildRecordOnly(prepared, failure, approval)),
              conflict: failure,
            };
          }

          return this.finish(
            prepared,
            {
              result: "failed",
              message: index === 0 ? failure.message : `${failure.message} (after ${index} of the changes were made)`,
            },
            approval,
            index > 0,
            result,
          );
        }
      }

      return this.finish(
        prepared,
        {
          result: "succeeded",
          ...(prepared.conflict ? { message: "Made on top of a newer version than was first seen" } : {}),
          ...(result?.metadata?.resourceVersion ? { resourceVersion: result.metadata.resourceVersion } : {}),
        },
        approval,
        true,
        result,
      );
    } finally {
      await release();
    }
  }

  /** A conflict's result before it is decided whether to ask again: not recorded yet. */
  private async buildRecordOnly(prepared: PreparedChange, failure: KubeRequestError, approval?: ChangeApproval) {
    const outcome: ChangeOutcome = { result: "conflict", message: failure.message };

    return { outcome, record: await this.buildRecord(prepared, outcome, approval), prepared };
  }

  /** Records a conflict the caller gives up on. */
  recordConflict(prepared: PreparedChange, message: string, approval?: ChangeApproval) {
    return this.finish(prepared, { result: "conflict", message }, approval, false);
  }

  /**
   * Prepares, asks and makes a change, and asks again after a conflict. `confirm` is the change's
   * own confirmation; without one the user is asked only about others' locks or a conflict.
   */
  async run(request: ChangeRequest, confirm?: ConfirmChange): Promise<ChangeRunResult> {
    let prepared = await this.prepare(request);
    let approval: ChangeApproval | undefined;

    for (let attempt = 0; ; attempt++) {
      // After a conflict that changed only the object's status, the user's decision stands.
      const decisionStands = attempt > 0 && !prepared.conflict;
      const needsSay = needsSayOf(prepared);
      const decision = decisionStands
        ? (approval ?? true)
        : confirm
          ? await confirm(prepared)
          : needsSay
            ? await this.dependencies.ask(prepared)
            : true;

      if (!decision) {
        return this.cancel(prepared);
      }

      approval = typeof decision === "object" ? decision : undefined;
      const result = await this.commit(prepared, approval);

      if (!result.conflict) {
        return result;
      }

      if (attempt >= maxConflictRetries) {
        return this.recordConflict(prepared, result.conflict.message, approval);
      }

      // Read it again, show the change on top of what is there now, and ask again.
      prepared = await this.prepare({ ...request, seenResourceVersion: prepared.resourceVersion }, prepared);
    }
  }
}
