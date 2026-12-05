/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readChangeRecord, recordIsAbout } from "../../change-records/common/change-record";
import { recordsAboutSelector } from "../../change-records/common/record-labels";
import { changeRecordEntries } from "./sources/change-records";
import { eventEntries, eventTimes, rolloutEventReasons } from "./sources/events";
import { helmReleaseOf, helmRevisionEntries } from "./sources/helm";
import { hpaEntries, scalesTarget } from "./sources/hpa";
import { configDataEntries, replicaEntries } from "./sources/managed-fields";
import { nodeEntries } from "./sources/nodes";
import { controllerOf, isOwnedBy, iso, parseTime, refOf } from "./sources/objects";
import { nodesOfPods, terminationEntries } from "./sources/pods";
import {
  controllerRevision,
  cronJobRunEntries,
  replicaSetRevision,
  revisionsOwnedBy,
  rolloutEntries,
  workloadConditionEntries,
} from "./sources/rollouts";
import { configReferencesOf } from "./template-diff";
import { isInWindow, mergeTimelineEntries, timeOf } from "./timeline-entry";

import type { ChangeRecord } from "../../change-records/common/change-record";
import type { RawObject } from "./raw-object";
import type { TimelineEntry, TimelineWindow } from "./timeline-entry";

export interface TimelineKubeRequest {
  readonly query?: Record<string, string | number>;
  /** Asks for the objects' metadata only (PartialObjectMetadata): no spec, no status, no data. */
  readonly metadataOnly?: boolean;
  /** Whether the path is a collection; the API server answers metadata in another form for a list. */
  readonly list?: boolean;
  readonly signal?: AbortSignal;
}

/** A GET on the cluster's API, as the frame's proxy serves it. Throws with `code` 403, 404, ... */
export type TimelineKubeGet = (path: string, request?: TimelineKubeRequest) => Promise<RawObject | undefined>;

export interface TimelineHistoryQuery {
  readonly namespace?: string;
  readonly kind?: string;
  readonly name?: string;
  readonly since: string;
  readonly until?: string;
  readonly limit: number;
}

export interface TimelineHistory {
  readonly entries: readonly TimelineEntry[];
  /** The oldest history the server holds. */
  readonly oldest?: string;
  /** Whether the server cut its answer short: more matched than the entries show. */
  readonly truncated?: boolean;
}

/**
 * A fuller history than the cluster keeps, such as the in-cluster Freelens server's recorder. The
 * timeline asks it only while `isAvailable()`, and falls back to what the cluster keeps when it fails.
 */
export interface TimelineHistorySource {
  readonly isAvailable: () => boolean;
  readonly fetch: (query: TimelineHistoryQuery, signal?: AbortSignal) => Promise<TimelineHistory>;
}

export const noTimelineHistory: TimelineHistorySource = {
  isAvailable: () => false,
  fetch: async () => ({ entries: [] }),
};

export interface TimelineTarget {
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
}

export interface TimelineCollectDependencies {
  readonly get: TimelineKubeGet;
  /** The change records of this cluster in this computer's log. */
  readonly localChangeRecords: () => readonly ChangeRecord[];
  /** Whether the cluster has the ChangeRecord kind, so that its records can be listed; undefined when it could not be asked. */
  readonly changeRecordsInCluster: () => boolean | undefined;
  readonly history?: TimelineHistorySource;
}

/** What one source read, or why it could not. */
export interface TimelineSourceStatus {
  readonly name: string;
  readonly note?: string;
  readonly error?: string;
}

export interface TimelineResult {
  readonly target: TimelineTarget;
  readonly window: TimelineWindow;
  /** Every entry once, newest first. */
  readonly entries: readonly TimelineEntry[];
  readonly sources: readonly TimelineSourceStatus[];
  /** The oldest history of the Freelens server, when it answered completely. */
  readonly historySince?: string;
  /**
   * Set when the server cut its answer short: the time its newest entries reach back to, or an empty
   * string when that is not known. Whatever is older is missing, whatever the server holds.
   */
  readonly historyReachesBackTo?: string;
}

/** The kinds the timeline knows how to follow beyond their own Events. */
export const timelineKinds = ["Deployment", "StatefulSet", "DaemonSet", "CronJob", "Pod", "Namespace"] as const;

export const limits = {
  pageSize: 500,
  podsOfWorkload: 1000,
  podsOfNamespace: 2000,
  warningEvents: 2000,
  podsWithOwnEvents: 20,
  eventsOfObject: 500,
  configReferences: 20,
  nodes: 10,
  jobs: 500,
  jobsWithPods: 50,
  namespaceObjects: 2000,
  fullRevisions: 40,
  changeRecords: 500,
  helmSecrets: 500,
  history: 2000,
  concurrency: 6,
} as const;

const workloadApis: Record<
  string,
  { base: string; resource: string; revisions: "replicasets" | "controllerrevisions" }
> = {
  Deployment: { base: "/apis/apps/v1", resource: "deployments", revisions: "replicasets" },
  StatefulSet: { base: "/apis/apps/v1", resource: "statefulsets", revisions: "controllerrevisions" },
  DaemonSet: { base: "/apis/apps/v1", resource: "daemonsets", revisions: "controllerrevisions" },
};

const enc = encodeURIComponent;

const namespaced = (base: string, namespace: string, resource: string, name?: string) =>
  `${base}/namespaces/${enc(namespace)}/${resource}${name ? `/${enc(name)}` : ""}`;

/** A label selector object as the `labelSelector` query parameter. */
export const toLabelSelectorQuery = (selector: RawObject | undefined) =>
  [
    ...Object.entries(selector?.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`),
    ...((selector?.matchExpressions ?? []) as RawObject[]).map(({ key, operator, values = [] }) => {
      switch (operator) {
        case "In":
          return `${key} in (${values.join(",")})`;
        case "NotIn":
          return `${key} notin (${values.join(",")})`;
        case "Exists":
          return key;
        default:
          return `!${key}`;
      }
    }),
  ].join(",");

/** "not allowed" for a 403, the API server's message otherwise. */
export const describeSourceError = (error: unknown) => {
  const record = (error ?? {}) as RawObject;

  if (record.code === 403) return "not allowed";
  if (record.code === 404) return "not found";

  return String(record.message ?? error)
    .split("\n")[0]
    .slice(0, 200);
};

class Aborted extends Error {}

/** Runs at most `size` tasks at once. */
const pool = (size: number) => {
  let running = 0;
  const waiting: (() => void)[] = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= size) await new Promise<void>((resolve) => waiting.push(resolve));

    running++;

    try {
      return await task();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
};

const clock = (time: number) => iso(time).slice(11, 16);

class Collector {
  readonly lists: TimelineEntry[][] = [];
  readonly sources: TimelineSourceStatus[] = [];
  historySince?: string;
  historyReachesBackTo?: string;
  private readonly limit = pool(limits.concurrency);
  private namespaceWarnings?: Promise<{ items: RawObject[]; truncated: boolean }>;

  constructor(
    private readonly dependencies: TimelineCollectDependencies,
    readonly window: TimelineWindow,
    private readonly signal?: AbortSignal,
  ) {}

  add(entries: readonly TimelineEntry[]) {
    this.lists.push([...entries]);
  }

  note(name: string, note: string) {
    this.sources.push({ name, note });
  }

  get(path: string, request: Omit<TimelineKubeRequest, "signal"> = {}) {
    if (this.signal?.aborted) throw new Aborted();

    return this.limit(() => this.dependencies.get(path, { ...request, signal: this.signal }));
  }

  /** Every item of a list, page by page, up to a limit; says when it stopped at the limit. */
  async list(path: string, max: number, request: Omit<TimelineKubeRequest, "signal"> = {}) {
    const items: RawObject[] = [];
    let next: string | undefined;

    do {
      const page = await this.get(path, {
        ...request,
        list: true,
        query: {
          ...request.query,
          limit: Math.min(limits.pageSize, max - items.length),
          ...(next ? { continue: next } : {}),
        },
      });

      items.push(...((page?.items ?? []) as RawObject[]));
      next = page?.metadata?.continue || undefined;
    } while (next && items.length < max);

    return { items, truncated: next !== undefined };
  }

  /** Says in the sources line that a list stopped at its limit: what follows is not all there is. */
  noteTruncated(
    name: string,
    what: string,
    result: { readonly items: readonly unknown[]; readonly truncated: boolean },
  ) {
    if (result.truncated) this.note(name, `only the first ${result.items.length} ${what} read`);
  }

  /** Runs a source; a source that fails is reported, and the others go on. */
  async source<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Aborted || this.signal?.aborted) throw new Aborted();

      this.sources.push({ name, error: describeSourceError(error) });

      return undefined;
    }
  }

  /** The Events of one object, by its uid; only its warnings when `warningsOnly`. */
  objectEvents(namespace: string, uid: string | undefined, name: string, warningsOnly = false) {
    return this.source(`Events of ${name}`, async () => {
      if (!uid) return;

      const { items } = await this.list(namespaced("/api/v1", namespace, "events"), limits.eventsOfObject, {
        query: { fieldSelector: `involvedObject.uid=${uid}${warningsOnly ? ",type=Warning" : ""}` },
      });

      this.add(eventEntries(items, this.window));
    });
  }

  /** The Warning Events of a namespace, read once and shared by the sources that filter them. */
  warnings(namespace: string) {
    this.namespaceWarnings ??= (async () => {
      const result = await this.source("Warning events", () =>
        this.list(namespaced("/api/v1", namespace, "events"), limits.warningEvents, {
          query: { fieldSelector: "type=Warning" },
        }),
      );
      const items = result?.items ?? [];
      const oldest = Math.min(...items.map((event) => eventTimes(event).first).filter(Number.isFinite));

      if (result) {
        this.note(
          "Events",
          `${items.length}${result.truncated ? " (the first)" : ""} warning${items.length === 1 ? "" : "s"}${Number.isFinite(oldest) ? `, since ${clock(oldest)} UTC` : ""}`,
        );
      }

      return { items, truncated: result?.truncated === true };
    })();

    return this.namespaceWarnings;
  }

  async relatedWarnings(namespace: string, isRelated: (involved: RawObject) => boolean) {
    const { items: events } = await this.warnings(namespace);

    this.add(
      eventEntries(
        events.filter((event) => isRelated(event.involvedObject ?? event.regarding ?? {})),
        this.window,
      ),
    );
  }

  /**
   * The change records of a timeline, this computer's and the cluster's. `about` asks the cluster
   * for the records of one object by label, so that a namespace with many records does not hide
   * them; without it the records of the namespace are listed, up to the limit, and filtered.
   */
  changeRecords(
    namespace: string | undefined,
    isRelated: (record: ChangeRecord) => boolean,
    about?: { readonly kind: string; readonly name: string },
  ) {
    return this.source("Change records", async () => {
      const local = this.dependencies.localChangeRecords();
      let inCluster: ChangeRecord[] = [];

      const keptInCluster = namespace ? this.dependencies.changeRecordsInCluster() : false;

      if (namespace && keptInCluster) {
        const result = await this.list(
          namespaced("/apis/freelens.app/v1alpha1", namespace, "changerecords"),
          limits.changeRecords,
          about ? { query: { labelSelector: recordsAboutSelector(about) } } : {},
        );

        this.noteTruncated("Change records", "change records", result);
        inCluster = result.items.map((item) => readChangeRecord(item.spec)).filter((record) => record !== undefined);
      }

      this.add(changeRecordEntries([...inCluster, ...local], this.window, isRelated));

      if (keptInCluster === undefined) {
        throw new Error("it is not known whether the cluster keeps change records; only this computer's are shown");
      }
    });
  }

  helmReleases(namespace: string, release?: string) {
    return this.source("Helm", async () => {
      const result = await this.list(namespaced("/api/v1", namespace, "secrets"), limits.helmSecrets, {
        query: { labelSelector: `owner=helm${release ? `,name=${release}` : ""}` },
        metadataOnly: true,
      });

      this.noteTruncated("Helm", "release Secrets", result);
      this.add(helmRevisionEntries(result.items, this.window));
    });
  }

  configReferences(namespace: string, podSpec: RawObject | undefined) {
    const references = configReferencesOf(podSpec).slice(0, limits.configReferences);

    return Promise.all(
      references.map(({ kind, name }) =>
        this.source(`${kind} ${name}`, async () => {
          const object = await this.get(
            namespaced("/api/v1", namespace, kind === "ConfigMap" ? "configmaps" : "secrets", name),
            {
              metadataOnly: true,
            },
          );

          if (object) this.add(configDataEntries(object, kind, this.window));
        }),
      ),
    );
  }

  nodes(names: readonly string[]) {
    const shown = names.slice(0, limits.nodes);

    if (names.length > shown.length) {
      this.note("Nodes", `${shown.length} of ${names.length} nodes read`);
    }

    return Promise.all(
      shown.map((name) =>
        this.source(`Node ${name}`, async () => {
          const node = await this.get(`/api/v1/nodes/${enc(name)}`);

          if (node) this.add(nodeEntries(node, this.window));
        }),
      ),
    );
  }

  autoscalers(namespace: string, kind: string, name: string) {
    return this.source("Autoscalers", async () => {
      const result = await this.list(
        namespaced("/apis/autoscaling/v2", namespace, "horizontalpodautoscalers"),
        limits.namespaceObjects,
      );

      this.noteTruncated("Autoscalers", "autoscalers", result);

      const mine = result.items.filter((hpa) => scalesTarget(hpa, kind, name));

      for (const hpa of mine) this.add(hpaEntries(hpa, this.window));

      await Promise.all(mine.map((hpa) => this.objectEvents(namespace, hpa.metadata?.uid, hpa.metadata?.name)));

      return mine;
    });
  }

  history(query: TimelineHistoryQuery) {
    const history = this.dependencies.history;

    if (!history?.isAvailable()) return;

    return this.source("Freelens server", async () => {
      const answer = await history.fetch(query, this.signal);

      const cut = answer.truncated === true || answer.entries.length >= query.limit;

      this.add(answer.entries);
      // What the server holds does not say how far back a cut answer reaches
      this.historySince = cut ? undefined : answer.oldest;
      this.note("Freelens server", answer.oldest ? `history since ${answer.oldest}` : "history");

      if (cut) {
        const reachesBack = answer.entries.map((entry) => entry.time).sort()[0];

        this.historyReachesBackTo = reachesBack ?? "";

        this.note(
          "Freelens server",
          `only the newest ${answer.entries.length} entries read${reachesBack ? `, back to ${reachesBack}` : ""}`,
        );
      }
    });
  }

  created(object: RawObject, apiVersion: string, kind: string) {
    const time = parseTime(object.metadata?.creationTimestamp);

    if (isInWindow(time, this.window)) {
      const ref = refOf(object, apiVersion, kind);

      this.add([
        {
          id: `created:${ref.uid}`,
          time: iso(time),
          kind: "created",
          severity: "info",
          object: ref,
          summary: `${kind} ${ref.name} created`,
          source: "cluster",
        },
      ]);
    }
  }
}

const restartsOf = (pod: RawObject) =>
  ((pod.status?.containerStatuses ?? []) as RawObject[]).reduce(
    (sum, status) => sum + Number(status.restartCount ?? 0),
    0,
  );

const podPrefixMatcher = (prefixes: readonly string[]) => (name: string) =>
  prefixes.some((prefix) => name.startsWith(prefix));

interface WorkloadOptions {
  /** The pod the timeline is about: its workload's other pods and their Events are left out. */
  readonly pod?: RawObject;
}

const collectWorkload = async (
  collector: Collector,
  kind: string,
  namespace: string,
  name: string,
  options: WorkloadOptions = {},
) => {
  const api = workloadApis[kind];
  const workload = await collector.get(namespaced(api.base, namespace, api.resource, name));

  if (!workload) return;

  const owner = refOf(workload, "apps/v1", kind);
  const selector = toLabelSelectorQuery(workload.spec?.selector);

  collector.created(workload, "apps/v1", kind);
  collector.add(workloadConditionEntries(workload, owner, collector.window));
  collector.add(replicaEntries(workload, "apps/v1", kind, collector.window));

  const revisionsRead = collector.source(kind === "Deployment" ? "ReplicaSets" : "Revisions", async () => {
    const result = await collector.list(
      namespaced("/apis/apps/v1", namespace, api.revisions),
      limits.namespaceObjects,
      {
        query: selector ? { labelSelector: selector } : {},
      },
    );
    const { items } = result;

    collector.noteTruncated(
      kind === "Deployment" ? "ReplicaSets" : "Revisions",
      kind === "Deployment" ? "ReplicaSets" : "revisions",
      result,
    );

    const revisions = revisionsOwnedBy(
      owner.uid,
      items,
      kind === "Deployment" ? replicaSetRevision : controllerRevision,
    );

    collector.add(rolloutEntries(workload, owner, revisions, collector.window));
    collector.note(
      kind === "Deployment" ? "ReplicaSets" : "Revisions",
      revisions.length
        ? `revisions ${revisions[0].revision}–${revisions[revisions.length - 1].revision} kept`
        : "no revision kept",
    );

    return revisions;
  });

  const release = helmReleaseOf(workload);
  const work: Promise<unknown>[] = [
    revisionsRead,
    collector.objectEvents(namespace, owner.uid, name),
    collector.autoscalers(namespace, kind, name),
    ...(release ? [collector.helmReleases(release.namespace, release.name)] : []),
  ];

  if (options.pod) {
    await Promise.all(work);

    return owner;
  }

  // The workload's own records are asked for by label; the namespace's list below, which can stop
  // at its limit, is for those of its pods and autoscaler.
  work.push(collector.changeRecords(namespace, (record) => recordIsAbout(record, owner), { kind, name }));

  // The pods of a Deployment are named after its ReplicaSets, which are named after it.
  const podPrefix = `${name}-`;
  const ownsPod = (pod: RawObject) => {
    const controller = controllerOf(pod);

    return kind === "Deployment"
      ? controller?.kind === "ReplicaSet" && String(controller.name).startsWith(podPrefix)
      : controller?.uid === owner.uid;
  };

  const podsRead = collector.source("Pods", async () => {
    const { items, truncated } = await collector.list(namespaced("/api/v1", namespace, "pods"), limits.podsOfWorkload, {
      query: selector ? { labelSelector: selector } : {},
    });
    const pods = items.filter(ownsPod);
    const terminations = terminationEntries(pods, collector.window);

    collector.add(terminations);
    collector.note(
      "Pods",
      `${pods.length}${truncated ? " (the first)" : ""} pod${pods.length === 1 ? "" : "s"}, the last termination of each container`,
    );

    const terminated = new Set(terminations.map((entry) => entry.object.uid ?? ""));

    await collector.nodes(nodesOfPods(pods, terminated));

    return pods;
  });

  const isPodOf = podPrefixMatcher([podPrefix]);
  const podUids = podsRead.then((pods) => new Set((pods ?? []).map((pod) => pod.metadata?.uid)));
  // A list stops at its limit in the order of names, not of time: when the namespace has more
  // warnings than that, the pods' own are asked for, those of pods that restarted first.
  const podWarnings = Promise.all([podsRead, collector.warnings(namespace)]).then(([pods, warnings]) =>
    warnings.truncated
      ? Promise.all(
          [...(pods ?? [])]
            .sort((left, right) => restartsOf(right) - restartsOf(left))
            .slice(0, limits.podsWithOwnEvents)
            .map((pod) => collector.objectEvents(namespace, pod.metadata?.uid, pod.metadata?.name, true)),
        )
      : undefined,
  );

  await Promise.all([
    ...work,
    podsRead,
    podWarnings,
    collector.configReferences(namespace, workload.spec?.template?.spec),
    collector.relatedWarnings(
      namespace,
      (involved) =>
        (involved.kind === "Pod" && isPodOf(String(involved.name))) ||
        (involved.kind === "ReplicaSet" && isPodOf(String(involved.name))) ||
        involved.uid === owner.uid,
    ),
    podUids.then((uids) =>
      collector.changeRecords(
        namespace,
        (record) =>
          recordIsAbout(record, owner) ||
          (record.target.uid !== undefined && uids.has(record.target.uid)) ||
          (record.target.kind === "HorizontalPodAutoscaler" && record.target.namespace === namespace),
      ),
    ),
  ]);

  return owner;
};

const collectCronJob = async (collector: Collector, namespace: string, name: string, options: WorkloadOptions = {}) => {
  const cronJob = await collector.get(namespaced("/apis/batch/v1", namespace, "cronjobs", name));

  if (!cronJob) return;

  const owner = refOf(cronJob, "batch/v1", "CronJob");
  const release = helmReleaseOf(cronJob);

  collector.created(cronJob, "batch/v1", "CronJob");

  const jobsRead = collector.source("Jobs", async () => {
    const result = await collector.list(namespaced("/apis/batch/v1", namespace, "jobs"), limits.jobs);
    const jobs = result.items.filter((job) => isOwnedBy(job, owner.uid));

    collector.noteTruncated("Jobs", "Jobs", result);

    collector.add(cronJobRunEntries(cronJob, jobs, collector.window));
    collector.note("Jobs", `${jobs.length} jobs kept`);

    return jobs;
  });

  const work: Promise<unknown>[] = [
    jobsRead,
    collector.objectEvents(namespace, owner.uid, name),
    ...(release ? [collector.helmReleases(release.namespace, release.name)] : []),
  ];

  if (options.pod) {
    await Promise.all(work);

    return owner;
  }

  const recentJobs = jobsRead.then((jobs) =>
    (jobs ?? [])
      .filter((job) => parseTime(job.status?.startTime ?? job.metadata?.creationTimestamp) >= collector.window.since)
      .slice(-limits.jobsWithPods),
  );
  const jobNames = recentJobs.then((jobs) => jobs.map((job) => String(job.metadata?.name)));

  await Promise.all([
    ...work,
    jobNames.then((names) =>
      names.length === 0
        ? undefined
        : collector.source("Pods", async () => {
            const result = await collector.list(namespaced("/api/v1", namespace, "pods"), limits.podsOfWorkload, {
              query: { labelSelector: `job-name in (${names.join(",")})` },
            });

            collector.noteTruncated("Pods", "pods", result);
            collector.add(terminationEntries(result.items, collector.window));
          }),
    ),
    jobNames.then((names) => {
      const isRelated = podPrefixMatcher(names.map((job) => `${job}-`));
      const jobs = new Set(names);

      return collector.relatedWarnings(
        namespace,
        (involved) =>
          (involved.kind === "Job" && jobs.has(involved.name)) ||
          (involved.kind === "Pod" && isRelated(String(involved.name))) ||
          involved.uid === owner.uid,
      );
    }),
    collector.configReferences(namespace, cronJob.spec?.jobTemplate?.spec?.template?.spec),
    jobNames.then((names) =>
      collector.changeRecords(
        namespace,
        (record) =>
          recordIsAbout(record, owner) || (record.target.kind === "Job" && names.includes(record.target.name)),
      ),
    ),
  ]);

  return owner;
};

/** A pod's own history, and the rollouts, scaling and releases of the workload it belongs to. */
const collectPod = async (collector: Collector, namespace: string, name: string) => {
  const pod = await collector.get(namespaced("/api/v1", namespace, "pods", name));

  if (!pod) return;

  const ref = refOf(pod, "v1", "Pod");

  collector.created(pod, "v1", "Pod");
  collector.add(terminationEntries([pod], collector.window));

  const owner = controllerOf(pod);
  const ownerWork = collector.source("Owner", async () => {
    if (owner?.kind === "ReplicaSet") {
      const replicaSet = await collector.get(namespaced("/apis/apps/v1", namespace, "replicasets", owner.name));
      const deployment = replicaSet && controllerOf(replicaSet);

      await collector.objectEvents(namespace, replicaSet?.metadata?.uid, owner.name);

      if (deployment?.kind === "Deployment") {
        await collectWorkload(collector, "Deployment", namespace, deployment.name, { pod });
      }
    } else if (owner?.kind === "StatefulSet" || owner?.kind === "DaemonSet") {
      await collectWorkload(collector, owner.kind, namespace, owner.name, { pod });
    } else if (owner?.kind === "Job") {
      const job = await collector.get(namespaced("/apis/batch/v1", namespace, "jobs", owner.name));
      const cronJob = job && controllerOf(job);

      await collector.objectEvents(namespace, job?.metadata?.uid, owner.name);

      if (cronJob?.kind === "CronJob") {
        await collectCronJob(collector, namespace, cronJob.name, { pod });
      }
    }
  });

  await Promise.all([
    ownerWork,
    collector.objectEvents(namespace, ref.uid, name),
    collector.configReferences(namespace, pod.spec),
    pod.spec?.nodeName ? collector.nodes([pod.spec.nodeName]) : undefined,
    collector.changeRecords(namespace, (record) => recordIsAbout(record, ref), { kind: "Pod", name }),
  ]);
};

const fullRevisionPath = (namespace: string, revisions: "replicasets" | "controllerrevisions", name: string) =>
  namespaced("/apis/apps/v1", namespace, revisions, name);

/** The rollouts of every workload of a namespace: revisions read as metadata, templates only for those in the window. */
const namespaceRollouts = (collector: Collector, namespace: string, revisions: "replicasets" | "controllerrevisions") =>
  collector.source(revisions === "replicasets" ? "ReplicaSets" : "Revisions", async () => {
    const owners = revisions === "replicasets" ? ["deployments"] : ["statefulsets", "daemonsets"];
    const [revisionList, ...ownerLists] = await Promise.all([
      collector.list(namespaced("/apis/apps/v1", namespace, revisions), limits.namespaceObjects, {
        metadataOnly: true,
      }),
      ...owners.map((resource) =>
        collector.list(namespaced("/apis/apps/v1", namespace, resource), limits.namespaceObjects, {
          metadataOnly: true,
        }),
      ),
    ]);
    const resourceNames = revisions === "replicasets" ? "ReplicaSets" : "revisions";

    collector.noteTruncated(revisions === "replicasets" ? "ReplicaSets" : "Revisions", resourceNames, revisionList);
    owners.forEach((resource, index) => collector.noteTruncated("Rollouts", resource, ownerLists[index]));

    const kinds: Record<string, string> = {
      deployments: "Deployment",
      statefulsets: "StatefulSet",
      daemonsets: "DaemonSet",
    };
    const workloads = owners.flatMap((resource, index) =>
      ownerLists[index].items.map((workload) => ({ workload, kind: kinds[resource] })),
    );
    const readRevision = revisions === "replicasets" ? replicaSetRevision : controllerRevision;
    let fullReads = 0;

    for (const { workload, kind } of workloads) {
      collector.created(workload, "apps/v1", kind);
    }

    await Promise.all(
      workloads.map(async ({ workload, kind }) => {
        const owner = refOf(workload, "apps/v1", kind);
        const kept = revisionsOwnedBy(owner.uid, revisionList.items, readRevision);
        const recent = new Set<number>();

        kept.forEach((revision, index) => {
          if (revision.created >= collector.window.since || index === kept.length - 1) {
            recent.add(index);
            if (index > 0) recent.add(index - 1);
          }
        });

        // Only a revision in the window, and the one before it, need their template.
        const withTemplates = await Promise.all(
          kept.map(async (revision, index) => {
            if (!recent.has(index) || fullReads >= limits.fullRevisions) return revision;

            fullReads++;

            const full = await collector
              .get(fullRevisionPath(namespace, revisions, revision.name))
              .catch(() => undefined);

            return full ? readRevision(full) : revision;
          }),
        );

        collector.add(rolloutEntries(workload, owner, withTemplates, collector.window));
      }),
    );

    if (fullReads >= limits.fullRevisions) {
      collector.note("Rollouts", `the diffs of the first ${limits.fullRevisions} revisions only`);
    }
  });

const collectNamespace = async (collector: Collector, name: string) => {
  // A user who may not get the Namespace still has its Events, workloads and records to read.
  const namespaceRead = collector.source("Namespace", async () => {
    const namespace = await collector.get(`/api/v1/namespaces/${enc(name)}`);

    if (namespace) collector.created(namespace, "v1", "Namespace");
  });

  const podsRead = collector.source("Pods", async () => {
    const { items, truncated } = await collector.list(namespaced("/api/v1", name, "pods"), limits.podsOfNamespace);
    const terminations = terminationEntries(items, collector.window);

    collector.add(terminations);
    collector.note(
      "Pods",
      `${items.length}${truncated ? " (the first)" : ""} pod${items.length === 1 ? "" : "s"}, the last termination of each container`,
    );

    const terminated = new Set(terminations.map((entry) => entry.object.uid ?? ""));

    // Only the nodes of pods that had trouble: a namespace's pods can be on every node.
    await collector.nodes(
      nodesOfPods(
        items.filter((pod) => terminated.has(pod.metadata?.uid)),
        terminated,
      ),
    );
  });

  await Promise.all([
    namespaceRead,
    podsRead,
    namespaceRollouts(collector, name, "replicasets"),
    namespaceRollouts(collector, name, "controllerrevisions"),
    collector.source("Jobs", async () => {
      const [jobs, cronJobs] = await Promise.all([
        collector.list(namespaced("/apis/batch/v1", name, "jobs"), limits.namespaceObjects, { metadataOnly: true }),
        collector.list(namespaced("/apis/batch/v1", name, "cronjobs"), limits.namespaceObjects, { metadataOnly: true }),
      ]);

      collector.noteTruncated("Jobs", "Jobs", jobs);
      collector.noteTruncated("Jobs", "CronJobs", cronJobs);

      for (const cronJob of cronJobs.items) {
        collector.created(cronJob, "batch/v1", "CronJob");
        collector.add(cronJobRunEntries(cronJob, jobs.items, collector.window));
      }
    }),
    collector.relatedWarnings(name, () => true),
    ...rolloutEventReasons.map((reason) =>
      collector.source(`${reason} events`, async () => {
        const result = await collector.list(namespaced("/api/v1", name, "events"), limits.eventsOfObject, {
          query: { fieldSelector: `reason=${reason}` },
        });

        collector.noteTruncated(`${reason} events`, "events", result);
        collector.add(eventEntries(result.items, collector.window));
      }),
    ),
    collector.source("Autoscalers", async () => {
      const result = await collector.list(
        namespaced("/apis/autoscaling/v2", name, "horizontalpodautoscalers"),
        limits.namespaceObjects,
      );

      collector.noteTruncated("Autoscalers", "autoscalers", result);

      for (const hpa of result.items) collector.add(hpaEntries(hpa, collector.window));
    }),
    collector.helmReleases(name),
    ...(["ConfigMap", "Secret"] as const).map((kind) =>
      collector.source(`${kind}s`, async () => {
        const result = await collector.list(
          namespaced("/api/v1", name, kind === "ConfigMap" ? "configmaps" : "secrets"),
          limits.namespaceObjects,
          { metadataOnly: true },
        );

        collector.noteTruncated(`${kind}s`, `${kind}s`, result);

        // Helm's own release Secrets show as Helm revisions.
        for (const object of result.items) {
          if (object.metadata?.labels?.owner !== "helm")
            collector.add(configDataEntries(object, kind, collector.window));
        }
      }),
    ),
    collector.changeRecords(name, (record) => record.target.namespace === name),
  ]);
};

/** Events and change records of an object the timeline does not follow further. */
const collectOther = async (collector: Collector, target: TimelineTarget) => {
  await collector.changeRecords(target.namespace, (record) => recordIsAbout(record, target), target);

  if (target.namespace) {
    await collector.relatedWarnings(
      target.namespace,
      (involved) => involved.kind === target.kind && involved.name === target.name,
    );
  }
};

/**
 * What changed and what went wrong about an object in a time window, from what the cluster keeps
 * (and from the Freelens server's history when it has one): read on demand, in bounded requests,
 * stopped by the signal.
 */
export const collectTimeline = async (
  target: TimelineTarget,
  window: TimelineWindow,
  dependencies: TimelineCollectDependencies,
  signal?: AbortSignal,
): Promise<TimelineResult> => {
  const collector = new Collector(dependencies, window, signal);
  const namespace = target.kind === "Namespace" ? target.name : target.namespace;

  const legacy = (async () => {
    if (target.kind === "Namespace") return collectNamespace(collector, target.name);
    if (!namespace) return collectOther(collector, target);
    if (target.kind === "Pod") return collectPod(collector, namespace, target.name);
    if (target.kind === "CronJob") return collectCronJob(collector, namespace, target.name);
    if (workloadApis[target.kind]) return collectWorkload(collector, target.kind, namespace, target.name);

    return collectOther(collector, target);
  })();

  await Promise.all([
    legacy,
    collector.history({
      namespace,
      ...(target.kind === "Namespace" ? {} : { kind: target.kind, name: target.name }),
      since: iso(window.since),
      until: iso(window.until),
      limit: limits.history,
    }),
  ]);

  return {
    target,
    window,
    entries: mergeTimelineEntries(...collector.lists).filter(
      // Sources read whole lists; what is newer than the window's end is not part of it.
      (entry) => timeOf(entry) <= window.until,
    ),
    sources: collector.sources,
    historySince: collector.historySince,
    historyReachesBackTo: collector.historyReachesBackTo,
  };
};
