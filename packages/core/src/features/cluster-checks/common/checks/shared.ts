/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeObject } from "@freelensapp/kube-object";

/** The raw object: the checks read the API fields, not the methods of a kind's class. */
export type Raw = { spec?: any; status?: any; metadata: KubeObject["metadata"] };

export const raw = (object: KubeObject): Raw => object as unknown as Raw;

export interface Condition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
}

export const conditionOf = (object: KubeObject, type: string): Condition | undefined =>
  (raw(object).status?.conditions as Condition[] | undefined)?.find((condition) => condition.type === type);

/** How long ago a timestamp of the API was, in milliseconds; 0 for a missing or unreadable one. */
export const ageMs = (timestamp: string | undefined, now: number): number => {
  const time = timestamp ? Date.parse(timestamp) : Number.NaN;

  return Number.isNaN(time) ? 0 : now - time;
};

export const minutes = (count: number) => count * 60_000;

export const hours = (count: number) => count * 3_600_000;

/** How long ago, for a person: "5 min ago", "3 h ago", "2 days ago". */
export const formatAgo = (ms: number): string => {
  if (ms < minutes(1)) return "just now";
  if (ms < hours(1)) return `${Math.floor(ms / minutes(1))} min ago`;
  if (ms < hours(48)) return `${Math.floor(ms / hours(1))} h ago`;

  return `${Math.floor(ms / hours(24))} days ago`;
};

/**
 * An index of a list, kept for as long as the list: the checks of one run get the same array of
 * each kind, so the checks that index it share one index rather than build one each.
 */
const memoized =
  <T extends KubeObject>(
    cache: WeakMap<readonly KubeObject[], Map<string, KubeObject[]>>,
    build: (objects: readonly T[]) => Map<string, T[]>,
  ) =>
  (objects: readonly T[]): Map<string, T[]> => {
    let index = cache.get(objects) as Map<string, T[]> | undefined;

    if (!index) {
      index = build(objects);
      cache.set(objects, index as Map<string, KubeObject[]>);
    }

    return index;
  };

const buildByNamespace = <T extends KubeObject>(objects: readonly T[]): Map<string, T[]> => {
  const index = new Map<string, T[]>();

  for (const object of objects) {
    const namespace = object.metadata.namespace ?? "";
    const list = index.get(namespace);

    if (list) {
      list.push(object);
    } else {
      index.set(namespace, [object]);
    }
  }

  return index;
};

/** The "namespace/name" of every object of a list, to look names up. */
export const namesOf = (objects: readonly KubeObject[]): Set<string> =>
  new Set(objects.map((object) => `${object.metadata.namespace ?? ""}/${object.metadata.name}`));

export const labelKey = (namespace: string | undefined, key: string, value: string | undefined) =>
  `${namespace ?? ""}\0${key}\0${value}`;

const buildByLabel = <T extends KubeObject>(objects: readonly T[]): Map<string, T[]> => {
  const index = new Map<string, T[]>();

  for (const object of objects) {
    for (const [key, value] of Object.entries(object.metadata.labels ?? {})) {
      const id = labelKey(object.metadata.namespace, key, value);
      const list = index.get(id);

      if (list) {
        list.push(object);
      } else {
        index.set(id, [object]);
      }
    }
  }

  return index;
};

const namespaceIndexes = new WeakMap<readonly KubeObject[], Map<string, KubeObject[]>>();
const labelIndexes = new WeakMap<readonly KubeObject[], Map<string, KubeObject[]>>();

/** The objects of a list by namespace. */
export const byNamespace = <T extends KubeObject>(objects: readonly T[]): Map<string, T[]> =>
  memoized<T>(namespaceIndexes, buildByNamespace)(objects);

/** The objects of a list by each of their labels in their namespace. */
export const byLabel = <T extends KubeObject>(objects: readonly T[]): Map<string, T[]> =>
  memoized<T>(labelIndexes, buildByLabel)(objects);
