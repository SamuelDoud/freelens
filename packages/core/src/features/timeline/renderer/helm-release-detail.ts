/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { inflateGzipCapped, maxUnpackedReleaseBytes } from "../../../common/utils/inflate-gzip-capped";
import { helmSecretName } from "../common/sources/helm";

import type { TimelineKubeGet } from "../common/collect";
import type { RawObject } from "../common/raw-object";
import type { TimelineEntry } from "../common/timeline-entry";

/** How many changed value paths the detail lists. */
const listedPaths = 20;

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/** A release as Helm stores it in a Secret: base64 (the Secret's) of base64 of gzipped JSON. */
export const decodeHelmRelease = async (secretData: string): Promise<RawObject> => {
  const bytes = bytesOf(atob(secretData));
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const json = gzipped ? await inflateGzipCapped(bytes, maxUnpackedReleaseBytes) : new TextDecoder().decode(bytes);

  return JSON.parse(json);
};

const paths = (value: unknown, prefix: string, into: Map<string, string>) => {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) paths(child, prefix ? `${prefix}.${key}` : key, into);
  } else {
    into.set(prefix, JSON.stringify(value));
  }

  return into;
};

/**
 * What a release revision changed since the one before: the chart, the app version, and which of
 * the values the user set changed. Only the paths of the values: they may hold passwords.
 */
export const describeHelmRevision = (release: RawObject, previous?: RawObject): string[] => {
  const chart = (of?: RawObject) =>
    of
      ? `${of.chart?.metadata?.name}-${of.chart?.metadata?.version} (app ${of.chart?.metadata?.appVersion ?? "?"})`
      : "";
  const lines = [
    previous && chart(previous) !== chart(release)
      ? `chart: ${chart(previous)} → ${chart(release)}`
      : `chart: ${chart(release)}`,
    release.info?.description ? `description: ${release.info.description}` : "",
  ];

  if (previous) {
    const before = paths(previous.config ?? {}, "", new Map());
    const after = paths(release.config ?? {}, "", new Map());
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (key) => before.get(key) !== after.get(key),
    );

    lines.push(
      changed.length
        ? `values changed: ${changed.slice(0, listedPaths).join(", ")}${changed.length > listedPaths ? ` and ${changed.length - listedPaths} more` : ""}`
        : "values: unchanged",
    );
  }

  return lines.filter(Boolean);
};

/** Reads and decodes one release revision and the one before it: only on demand, for one entry. */
export const loadHelmRevisionDetail = async (get: TimelineKubeGet, entry: TimelineEntry, signal?: AbortSignal) => {
  const match = /^helm:([^/]+)\/(.+):(\d+)$/.exec(entry.id);

  if (!match) return undefined;

  const [, namespace, release, revisionText] = match;
  const revision = Number(revisionText);
  const read = async (number: number) => {
    if (number < 1) return undefined;

    try {
      const secret = await get(
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/secrets/${encodeURIComponent(helmSecretName(release, number))}`,
        { signal },
      );

      return secret?.data?.release ? decodeHelmRelease(secret.data.release) : undefined;
    } catch (error) {
      if (signal?.aborted) throw error;

      return undefined;
    }
  };
  const [current, previous] = await Promise.all([read(revision), read(revision - 1)]);

  return current ? describeHelmRevision(current, previous).join("\n") : undefined;
};
