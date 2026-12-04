/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { RawObject } from "../raw-object";
import type { TimelineObjectRef } from "../timeline-entry";

/**
 * The reference of an object of a known kind. The object's own apiVersion and kind are not used: a
 * list's items lack them, and a metadata-only list calls each item a PartialObjectMetadata.
 */
export const refOf = (object: RawObject, apiVersion: string, kind: string): TimelineObjectRef => ({
  apiVersion,
  kind,
  namespace: object.metadata?.namespace,
  name: object.metadata?.name ?? "",
  uid: object.metadata?.uid,
});

export const parseTime = (value: unknown) => (typeof value === "string" ? Date.parse(value) : Number.NaN);

export const iso = (time: number) => new Date(time).toISOString();

export const ownerUidsOf = (object: RawObject): string[] =>
  (object.metadata?.ownerReferences ?? []).map((owner: RawObject) => owner.uid).filter(Boolean);

export const isOwnedBy = (object: RawObject, ownerUid: string | undefined) =>
  ownerUid !== undefined && ownerUidsOf(object).includes(ownerUid);

export const controllerOf = (object: RawObject): RawObject | undefined =>
  (object.metadata?.ownerReferences ?? []).find((owner: RawObject) => owner.controller) ??
  object.metadata?.ownerReferences?.[0];

/** One line: no line breaks, at most `max` characters. */
export const oneLine = (text: unknown, max = 240) => {
  const line = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();

  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
