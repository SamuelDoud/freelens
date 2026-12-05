/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { formatKubeApiResource } from "../rbac";

import type { KubeApiResourceDescriptor } from "../rbac";

/** How long a refusal is believed: a role may be granted meanwhile, and the next list finds out. */
export const forbiddenMemoryTtlMs = 10 * 60 * 1000;

/**
 * The namespaces in which the API server refused to list a resource, so that the
 * lists that follow leave them out instead of asking for the same refusal again.
 */
export interface ForbiddenNamespaces {
  /** False only for a namespace that was refused less than the TTL ago */
  mayList(resource: KubeApiResourceDescriptor, namespace: string): boolean;
  note(resource: KubeApiResourceDescriptor, namespace: string): void;
  clear(): void;
}

export const createForbiddenNamespaces = ({
  ttlMs = forbiddenMemoryTtlMs,
  now = Date.now,
}: {
  ttlMs?: number;
  now?: () => number;
} = {}): ForbiddenNamespaces => {
  const expiries = new Map<string, number>();
  const keyOf = (resource: KubeApiResourceDescriptor, namespace: string) =>
    `${formatKubeApiResource(resource)}\n${namespace}`;

  return {
    mayList: (resource, namespace) => {
      const key = keyOf(resource, namespace);
      const expiry = expiries.get(key);

      if (expiry === undefined) {
        return true;
      }

      if (expiry > now()) {
        return false;
      }

      expiries.delete(key);

      return true;
    },
    note: (resource, namespace) => {
      expiries.set(keyOf(resource, namespace), now() + ttlMs);
    },
    clear: () => expiries.clear(),
  };
};
