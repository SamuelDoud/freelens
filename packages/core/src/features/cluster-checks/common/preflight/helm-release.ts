/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { inflateGzipCapped, maxUnpackedReleaseBytes } from "../../../../common/utils/inflate-gzip-capped";
import { objectsOfManifest } from "./api-usage";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ManifestObject } from "./api-usage";

/** One Helm release as the cluster keeps it: a Secret or ConfigMap per revision, labelled by Helm. */
export interface HelmReleaseRecord {
  readonly holder: KubeObject;
  readonly release: string;
  readonly revision: number;
  /** The namespace the release was installed in. */
  readonly namespace: string;
}

const isHelmHolder = (object: KubeObject) =>
  object.metadata.labels?.owner === "helm" && object.metadata.labels?.name !== undefined;

/**
 * The deployed revision of each release among the Secrets and ConfigMaps Helm keeps: only that one
 * is what runs, and only labels are read, so that nothing is decoded to find it.
 */
export const deployedReleases = (holders: readonly KubeObject[]): HelmReleaseRecord[] => {
  const latest = new Map<string, HelmReleaseRecord>();

  for (const holder of holders) {
    if (!isHelmHolder(holder) || holder.metadata.labels?.status !== "deployed") {
      continue;
    }

    const labels = holder.metadata.labels ?? {};
    const record = {
      holder,
      release: labels.name ?? "",
      revision: Number(labels.version) || 0,
      namespace: holder.metadata.namespace ?? "",
    };
    const key = `${record.namespace}/${record.release}`;
    const known = latest.get(key);

    if (!known || known.revision < record.revision) {
      latest.set(key, record);
    }
  }

  return [...latest.values()];
};

const bytesOf = (binary: string): Uint8Array => Uint8Array.from(binary, (character) => character.charCodeAt(0));

/**
 * The manifest objects of a release, decoded from its record: base64, then gzip, then JSON. A Secret
 * is base64 once more, as every Secret is. Decoded on demand, one release at a time, and not kept.
 * A release that unpacks to more than the cap is refused with `TooLargeWhenUnpackedError`.
 */
export const decodeReleaseManifest = async (holder: KubeObject, signal?: AbortSignal): Promise<ManifestObject[]> => {
  const encoded: string | undefined = (holder as unknown as { data?: Record<string, string> }).data?.release;

  if (!encoded) {
    return [];
  }

  const helmText = holder.kind === "Secret" ? atob(encoded) : encoded;
  const packed = bytesOf(atob(helmText));
  const json =
    packed[0] === 0x1f && packed[1] === 0x8b
      ? await inflateGzipCapped(packed, maxUnpackedReleaseBytes, signal)
      : new TextDecoder().decode(packed);
  const manifest = (JSON.parse(json) as { manifest?: string }).manifest ?? "";

  return objectsOfManifest(manifest);
};
