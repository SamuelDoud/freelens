/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeObject } from "@freelensapp/kube-object";

export const lastAppliedAnnotation = "kubectl.kubernetes.io/last-applied-configuration";

/** The apiVersion that `kubectl apply` last sent for an object: where a manifest in an old API version still lives. */
export const lastAppliedApiVersion = (object: KubeObject): string | undefined => {
  const annotation = object.metadata.annotations?.[lastAppliedAnnotation];

  // The annotation holds the whole manifest, a Secret's data included: only the apiVersion is read from it, and kept nowhere.
  return annotation ? /"apiVersion"\s*:\s*"([^"]+)"/.exec(annotation)?.[1] : undefined;
};

/** One object a Helm release's manifest declares. */
export interface ManifestObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "");

/**
 * The objects of a rendered Helm manifest: the apiVersion, kind and name of each YAML document. Read
 * line by line rather than parsed, because a manifest can be large and only three fields of the top
 * of each document matter.
 */
export const objectsOfManifest = (manifest: string): ManifestObject[] => {
  const objects: ManifestObject[] = [];

  for (const document of manifest.split(/^---\s*$/m)) {
    const apiVersion = /^apiVersion:\s*(.+)$/m.exec(document)?.[1];
    const kind = /^kind:\s*(.+)$/m.exec(document)?.[1];

    if (apiVersion && kind) {
      const name = /^metadata:\s*\n(?:[ ]{2}.*\n)*?[ ]{2}name:\s*(.+)$/m.exec(document)?.[1];

      objects.push({ apiVersion: unquote(apiVersion), kind: unquote(kind), name: name ? unquote(name) : "(unnamed)" });
    }
  }

  return objects;
};

/** One series of the API server's metric of deprecated API requests: an API some client still calls. */
export interface DeprecatedApiRequest {
  readonly group: string;
  readonly version: string;
  readonly resource: string;
  readonly removedRelease: string;
}

/** Reads the series of `apiserver_requested_deprecated_apis` out of the API server's /metrics text. */
export const parseDeprecatedApiMetric = (text: string): DeprecatedApiRequest[] => {
  const requests: DeprecatedApiRequest[] = [];

  for (const line of text.split("\n")) {
    if (!line.startsWith("apiserver_requested_deprecated_apis{")) {
      continue;
    }

    const label = (name: string) => new RegExp(`[{,]${name}="([^"]*)"`).exec(line)?.[1];
    const resource = label("resource");
    const version = label("version");
    const removedRelease = label("removed_release");

    if (resource && version && removedRelease) {
      requests.push({ group: label("group") ?? "", version, resource, removedRelease });
    }
  }

  return requests;
};
