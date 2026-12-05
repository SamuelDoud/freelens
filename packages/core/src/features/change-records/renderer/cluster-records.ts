/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readChangeRecord } from "../common/change-record";
import { toLabelValue } from "../common/locks";
import { recordsAboutSelector, targetKindLabel, targetNameLabel, targetUidLabel } from "../common/record-labels";
import { KubeRequestError, toKubeRequestError } from "./kube-access";

import type { ChangeRecord } from "../common/change-record";
import type { KubeAccess, RawObject } from "./kube-access";

export const changeRecordGroupVersion = "freelens.app/v1alpha1";
export const settingsConfigMap = { namespace: "kube-public", name: "freelens-change-records" };
export const defaultRetentionDays = 30;
export const defaultClusterScopedNamespace = "default";
export const reportingController = "freelens.app/freelens";

/** What every Freelens client of a cluster shares about its records, from the ConfigMap of the bundle. */
export interface SharedChangeSettings {
  readonly retentionDays: number;
  readonly clusterScopedNamespace: string;
}

/** The namespace a record or an Event of a target goes in. */
export const recordNamespaceOf = (record: Pick<ChangeRecord, "target">, clusterScopedNamespace: string) =>
  record.target.namespace ?? clusterScopedNamespace;

/** A ChangeRecord object for a record. Its name is the record's id, so a record is written once. */
export const toChangeRecordObject = (record: ChangeRecord, namespace: string): RawObject => ({
  apiVersion: changeRecordGroupVersion,
  kind: "ChangeRecord",
  metadata: {
    name: record.id,
    namespace,
    labels: {
      "app.kubernetes.io/managed-by": "freelens",
      [targetKindLabel]: toLabelValue(record.target.kind),
      [targetNameLabel]: toLabelValue(record.target.name),
      ...(record.target.uid ? { [targetUidLabel]: toLabelValue(record.target.uid) } : {}),
      "freelens.app/via": record.via.kind,
      "freelens.app/action": toLabelValue(record.action),
      "freelens.app/outcome": record.outcome.result,
    },
  },
  spec: JSON.parse(JSON.stringify(record)),
});

/** A "2026-01-02T03:04:05.000000Z": an Event's time is a MicroTime. */
const microTime = (iso: string) => {
  const milliseconds = Date.parse(iso);

  return (Number.isFinite(milliseconds) ? new Date(milliseconds) : new Date())
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
};

/** An events.k8s.io/v1 Event about the change, on the changed object, for anyone who looks at it. */
export const toChangeEvent = (record: ChangeRecord, namespace: string, instance: string): RawObject => {
  const note = `${record.summary} (by ${record.actor.username}${
    record.via.kind === "agent" ? ` via ${record.via.agent ?? record.via.provider ?? "an agent"}` : ""
  }; Freelens change record ${record.id})`;

  return {
    apiVersion: "events.k8s.io/v1",
    kind: "Event",
    metadata: { generateName: "freelens-change-", namespace },
    eventTime: microTime(record.finishedAt),
    reportingController,
    reportingInstance: instance.slice(0, 128),
    action: record.action.slice(0, 128),
    reason: "FreelensChange",
    type: record.outcome.result === "succeeded" ? "Normal" : "Warning",
    regarding: {
      apiVersion: record.target.apiVersion,
      kind: record.target.kind,
      name: record.target.name,
      ...(record.target.namespace ? { namespace: record.target.namespace } : {}),
      ...(record.target.uid ? { uid: record.target.uid } : {}),
    },
    note: note.length > 1024 ? `${note.slice(0, 1021)}...` : note,
  };
};

export const readSharedSettings = (configMap: RawObject | undefined): SharedChangeSettings => {
  const days = Number.parseInt(String(configMap?.data?.retentionDays ?? ""), 10);
  const namespace = String(configMap?.data?.clusterScopedNamespace ?? "").trim();

  return {
    retentionDays: Number.isFinite(days) && days > 0 ? days : defaultRetentionDays,
    clusterScopedNamespace: namespace || defaultClusterScopedNamespace,
  };
};

export const prunePeriodMs = 24 * 60 * 60 * 1000;

/** Whether this client should prune the cluster's records now: at most once a day. */
export const isPruneDue = (lastPrunedAt: number | undefined, now: number) =>
  lastPrunedAt === undefined || now - lastPrunedAt >= prunePeriodMs;

/**
 * The records older than the retention, by when the cluster made them: the time inside a record is
 * the writer's, and a clock that is ahead would keep a record for ever, and one that is behind would
 * delete it early. The time inside is only the fallback for an object without a creation time.
 */
export const expiredRecords = (objects: readonly RawObject[], retentionDays: number, now: number) => {
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;

  return objects.filter((object) => {
    const time = Date.parse(object.metadata?.creationTimestamp ?? object.spec?.finishedAt ?? "");

    return Number.isFinite(time) && time < cutoff;
  });
};

export interface PruneOptions {
  /** How many records one request lists */
  readonly pageSize?: number;
  /** How many it deletes in one run, the rest waiting for the next */
  readonly maxDeletes?: number;
  /** How many deletes it sends a second */
  readonly perSecond?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface PruneResult {
  readonly deleted: number;
  /** There are records left that a later run has to look at: the run ended at its cap, or the list expired */
  readonly more: boolean;
  /** The user may not delete, or not list: nothing more to try here */
  readonly forbidden: boolean;
}

const defaultPrune = { pageSize: 500, maxDeletes: 2_000, perSecond: 10 } as const;
/** Namespaces that refuse the delete, one after another, after which the user is taken as unable to prune. */
const forbiddenNamespacesInARow = 3;

const recordsPath = (namespace?: string) =>
  namespace
    ? `/apis/${changeRecordGroupVersion}/namespaces/${encodeURIComponent(namespace)}/changerecords`
    : `/apis/${changeRecordGroupVersion}/changerecords`;

/** The records of a cluster that live in it: ChangeRecord objects, and Events. */
export class ClusterRecords {
  constructor(private readonly kube: KubeAccess) {}

  /** Whether the cluster has the ChangeRecord kind: the bundle was installed. */
  /** Whether the cluster has the kind; undefined when the answer failed for a reason that says nothing about it. */
  async isInstalled(): Promise<boolean | undefined> {
    try {
      const resources = await this.kube({ method: "GET", path: `/apis/${changeRecordGroupVersion}` });

      return ((resources?.resources ?? []) as RawObject[]).some((resource) => resource.name === "changerecords");
    } catch (error) {
      const code = error instanceof KubeRequestError ? error.code : undefined;

      return code === 403 || code === 404 ? false : undefined;
    }
  }

  async sharedSettings(): Promise<SharedChangeSettings> {
    try {
      return readSharedSettings(
        await this.kube({
          method: "GET",
          path: `/api/v1/namespaces/${settingsConfigMap.namespace}/configmaps/${settingsConfigMap.name}`,
        }),
      );
    } catch {
      return readSharedSettings(undefined);
    }
  }

  async writeRecord(record: ChangeRecord, namespace: string): Promise<void> {
    await this.kube({ method: "POST", path: recordsPath(namespace), body: toChangeRecordObject(record, namespace) });
  }

  async writeEvent(record: ChangeRecord, namespace: string, instance: string): Promise<void> {
    await this.kube({
      method: "POST",
      path: `/apis/events.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/events`,
      body: toChangeEvent(record, namespace, instance),
    });
  }

  /** The records in the cluster, all of them or those of an object. */
  async list(about?: {
    readonly uid?: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }) {
    const labelSelector = about
      ? about.uid
        ? `${targetUidLabel}=${toLabelValue(about.uid)}`
        : recordsAboutSelector(about)
      : undefined;
    const list = await this.kube({
      method: "GET",
      path: recordsPath(about?.namespace),
      query: labelSelector ? { labelSelector } : undefined,
    });

    return ((list?.items ?? []) as RawObject[])
      .map((object) => readChangeRecord(object.spec))
      .filter((record): record is ChangeRecord => record !== undefined);
  }

  /**
   * Deletes the records older than the retention: in pages, at a few a second and not more than a run's
   * share, so that a cluster that holds thousands of them is not hit with all of them at once. Throws when
   * the list could not be read for a reason other than a refusal, so that the run counts as not made.
   */
  async prune(retentionDays: number, now: number, options: PruneOptions = {}): Promise<PruneResult> {
    const { pageSize, maxDeletes, perSecond } = { ...defaultPrune, ...options };
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const refusing = new Set<string>();
    let refusingInARow = 0;
    let deleted = 0;
    let token: string | undefined;

    do {
      let page: RawObject | undefined;

      try {
        page = await this.kube({
          method: "GET",
          path: recordsPath(),
          query: { limit: pageSize, ...(token ? { continue: token } : {}) },
        });
      } catch (error) {
        const code = toKubeRequestError(error).code;

        // The user may not list them: there is nothing to prune, which a later run would find too
        if (code === 403) {
          return { deleted, more: false, forbidden: true };
        }

        // The cluster no longer holds the place the list was at: what is left waits for the next run
        if (code === 410) {
          return { deleted, more: true, forbidden: false };
        }

        throw error;
      }

      token = (page?.metadata?.continue as string | undefined) || undefined;

      for (const object of expiredRecords((page?.items ?? []) as RawObject[], retentionDays, now)) {
        const namespace = String(object.metadata.namespace ?? "");

        if (refusing.has(namespace)) {
          continue;
        }

        if (deleted >= maxDeletes) {
          return { deleted, more: true, forbidden: false };
        }

        try {
          await this.kube({
            method: "DELETE",
            path: `${recordsPath(namespace)}/${encodeURIComponent(object.metadata.name)}`,
          });
          deleted++;
          refusingInARow = 0;
        } catch (error) {
          const code = toKubeRequestError(error).code;

          // Someone else pruned it first
          if (code === 404) {
            deleted++;
          } else if (code === 403) {
            refusing.add(namespace);

            if (++refusingInARow >= forbiddenNamespacesInARow) {
              return { deleted, more: false, forbidden: true };
            }
          }
        }

        await sleep(1000 / perSecond);
      }
    } while (token);

    return { deleted, more: false, forbidden: false };
  }
}
