/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readChangeRecord } from "../common/change-record";
import { toLabelValue } from "../common/locks";
import { toKubeRequestError } from "./kube-access";

import type { ChangeRecord } from "../common/change-record";
import type { KubeAccess, RawObject } from "./kube-access";

export const changeRecordGroupVersion = "freelens.app/v1alpha1";
export const settingsConfigMap = { namespace: "kube-public", name: "freelens-change-records" };
export const defaultRetentionDays = 30;
export const defaultClusterScopedNamespace = "default";
export const reportingController = "freelens.app/freelens";

export const targetUidLabel = "freelens.app/target-uid";
export const targetKindLabel = "freelens.app/target-kind";
export const targetNameLabel = "freelens.app/target-name";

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

const prunePeriodMs = 24 * 60 * 60 * 1000;

/** Whether this client should prune the cluster's records now: at most once a day. */
export const isPruneDue = (lastPrunedAt: number | undefined, now: number) =>
  lastPrunedAt === undefined || now - lastPrunedAt >= prunePeriodMs;

/** The records older than the retention: by when they finished, or when the object was made. */
export const expiredRecords = (objects: readonly RawObject[], retentionDays: number, now: number) => {
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;

  return objects.filter((object) => {
    const time = Date.parse(object.spec?.finishedAt ?? object.metadata?.creationTimestamp ?? "");

    return Number.isFinite(time) && time < cutoff;
  });
};

const recordsPath = (namespace?: string) =>
  namespace
    ? `/apis/${changeRecordGroupVersion}/namespaces/${encodeURIComponent(namespace)}/changerecords`
    : `/apis/${changeRecordGroupVersion}/changerecords`;

/** The records of a cluster that live in it: ChangeRecord objects, and Events. */
export class ClusterRecords {
  constructor(private readonly kube: KubeAccess) {}

  /** Whether the cluster has the ChangeRecord kind: the bundle was installed. */
  async isInstalled(): Promise<boolean> {
    try {
      const resources = await this.kube({ method: "GET", path: `/apis/${changeRecordGroupVersion}` });

      return ((resources?.resources ?? []) as RawObject[]).some((resource) => resource.name === "changerecords");
    } catch {
      return false;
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
        : `${targetKindLabel}=${toLabelValue(about.kind)},${targetNameLabel}=${toLabelValue(about.name)}`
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

  /** Deletes the records older than the retention; returns how many it deleted. */
  async prune(retentionDays: number, now: number): Promise<number> {
    const list = await this.kube({ method: "GET", path: recordsPath() });
    const expired = expiredRecords((list?.items ?? []) as RawObject[], retentionDays, now);
    let deleted = 0;

    for (const object of expired) {
      try {
        await this.kube({
          method: "DELETE",
          path: `${recordsPath(object.metadata.namespace)}/${encodeURIComponent(object.metadata.name)}`,
        });
        deleted++;
      } catch (error) {
        // Not allowed in that namespace, or someone else pruned it first: leave it to them.
        if (toKubeRequestError(error).code === 404) {
          deleted++;
        }
      }
    }

    return deleted;
  }
}
