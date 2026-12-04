/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * The messages between a Combined multiview, in the window's root frame, and
 * the frames of its clusters. Each cluster's frame reads its cluster through
 * its own connection and turns the objects of a kind into compact rows; the
 * root frame merges the rows of all of them. They talk with `postMessage`,
 * frame to parent, which reaches across the process of each cluster's frame
 * without going through the main process.
 */

export const combinedKindIds = [
  "pods",
  "deployments",
  "statefulsets",
  "daemonsets",
  "replicasets",
  "jobs",
  "cronjobs",
  "nodes",
  "namespaces",
  "events",
  "findings",
] as const;

export type CombinedKindId = (typeof combinedKindIds)[number];

export const isCombinedKindId = (value: unknown): value is CombinedKindId =>
  typeof value === "string" && (combinedKindIds as readonly string[]).includes(value);

/** One object, as compact as the columns of its kind allow. */
export interface CombinedRow {
  readonly uid: string;
  readonly name: string;
  readonly namespace?: string;
  /** The API path of the object, which its cluster's frame loads it from for its details. */
  readonly selfLink: string;
  /** What the columns of the kind show, in the order the kind defines. */
  readonly cells: readonly unknown[];
}

export const messagePrefix = "freelens:combined:";

/** From the root frame to a cluster's frame. */
export type ToClusterFrame =
  /** Asks the frame to say `hello`, for a view that opened after the frame had loaded. */
  | { readonly type: "freelens:combined:ping" }
  /**
   * Rows of a kind, in these namespaces (all when `null`), until `unwatch`.
   * A new `watch` with the same id replaces it.
   */
  | {
      readonly type: "freelens:combined:watch";
      readonly watchId: number;
      readonly kind: CombinedKindId;
      readonly namespaces: readonly string[] | null;
    }
  | { readonly type: "freelens:combined:unwatch"; readonly watchId: number }
  /** Shows the details of one object in the frame, or nothing more when `null`. */
  | { readonly type: "freelens:combined:details"; readonly selfLink: string | null }
  /** Opens a view of the frame, such as the list of a kind the Combined view does not list. */
  | { readonly type: "freelens:combined:open"; readonly path: string }
  /** The frame is shown on its own again: a frame left on the details page goes to its start. */
  | { readonly type: "freelens:combined:leave" };

/** From a cluster's frame to the root frame. */
export type FromClusterFrame =
  /** The frame listens; whatever the root had asked before is to be asked again. */
  | { readonly type: "freelens:combined:hello" }
  /** The namespaces of the cluster the user may see. */
  | { readonly type: "freelens:combined:namespaces"; readonly names: readonly string[] }
  /**
   * What changed in the rows of a watch since the last batch: rows added or
   * changed, and the uids of rows removed. `reset` drops every row before.
   */
  | {
      readonly type: "freelens:combined:rows";
      readonly watchId: number;
      readonly reset: boolean;
      readonly upserts: readonly CombinedRow[];
      readonly removals: readonly string[];
      readonly loaded: boolean;
      readonly error?: string;
    }
  /** The user closed the details the frame showed. */
  | { readonly type: "freelens:combined:details-closed" };

const hasType = (value: unknown): value is { type: string } =>
  typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";

export const isCombinedMessage = (value: unknown): value is ToClusterFrame | FromClusterFrame =>
  hasType(value) && value.type.startsWith(messagePrefix);

/**
 * The origin of the root frame, seen from a cluster's frame, whose host is the
 * root's with the cluster id in front: messages are only taken from it and sent to it.
 */
export const rootOriginOf = (frameLocation: Pick<Location, "protocol" | "host">, clusterId: string) => {
  const prefix = `${clusterId}.`;
  const host = frameLocation.host.startsWith(prefix) ? frameLocation.host.slice(prefix.length) : frameLocation.host;

  return `${frameLocation.protocol}//${host}`;
};

/** The origin of a cluster's frame, seen from the root frame. */
export const clusterFrameOriginOf = (rootLocation: Pick<Location, "protocol" | "host">, clusterId: string) =>
  `${rootLocation.protocol}//${clusterId}.${rootLocation.host}`;
