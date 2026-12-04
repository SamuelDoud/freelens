/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { action, compareStructural, computed, observable, reaction } from "mobx";
import { isCombinedMessage } from "../../common/combined-protocol";
import { combinedKindOf, createdOf } from "./combined-kinds";
import { CombinedRows } from "./combined-rows";

import type { CombinedKindId, FromClusterFrame, ToClusterFrame } from "../../common/combined-protocol";

export interface CombinedFrames {
  post: (clusterId: string, message: ToClusterFrame) => void;
  /** The cluster whose frame sent a message; undefined for any other window. */
  clusterIdOf: (source: MessageEventSource | null) => string | undefined;
  /** Listens to the messages the window gets, until the returned function is called. */
  listen: (listener: (event: Pick<MessageEvent, "source" | "data">) => void) => () => void;
}

export interface CombinedSessionDependencies {
  readonly frames: CombinedFrames;
  readonly clusterName: (clusterId: string) => string;
  /** The clusters whose rows the list shows: those the Cluster filter selects, connected, without duplicates. */
  readonly clusterIds: () => readonly string[];
  /** The namespaces the Namespace filter selects; all when `null`. */
  readonly namespaces: () => readonly string[] | null;
  readonly kind: () => CombinedKindId;
  /** The user closed the details a cluster's frame showed. */
  readonly onDetailsClosed?: (clusterId: string) => void;
  /** A cluster's frame started listening. */
  readonly onHello?: (clusterId: string) => void;
  readonly publishDelayMs?: number;
}

let lastWatchId = 0;

/**
 * The root frame's side of a Combined multiview: it asks each cluster's
 * frame for the rows of the kind in the namespaces shown, and merges what
 * they send. A watch is asked again whenever a frame says hello, which it
 * does when it starts, so a frame that reloads or reconnects comes back
 * into the list by itself.
 */
export class CombinedSession {
  readonly rows: CombinedRows;
  private readonly namespacesOf = observable.map<string, readonly string[]>({}, { deep: false });
  private readonly watchIds = new Map<string, number>();
  /** The clusters whose frame has said hello, and so listens. */
  private readonly listening = new Set<string>();

  constructor(private readonly dependencies: CombinedSessionDependencies) {
    this.rows = new CombinedRows({
      clusterName: dependencies.clusterName,
      createdOf: (row) => createdOf(combinedKindOf(dependencies.kind()), row),
      publishDelayMs: dependencies.publishDelayMs,
    });
  }

  /** Every namespace of the clusters listed, for the Namespace filter. */
  @computed get allNamespaces(): string[] {
    const names = new Set<string>();

    for (const clusterId of this.dependencies.clusterIds()) {
      for (const name of this.namespacesOf.get(clusterId) ?? []) {
        names.add(name);
      }
    }

    return [...names].sort();
  }

  /** Starts listening and asking, until the returned function is called. */
  start(): () => void {
    const stopListening = this.dependencies.frames.listen((event) => this.receive(event));
    const stopFollowing = reaction(
      () => ({
        kind: this.dependencies.kind(),
        namespaces: this.dependencies.namespaces(),
        clusterIds: [...this.dependencies.clusterIds()],
      }),
      (wanted, previous) => this.follow(wanted, previous),
      { equals: compareStructural },
    );

    // Frames that loaded before the view opened have said hello already.
    for (const clusterId of this.dependencies.clusterIds()) {
      this.dependencies.frames.post(clusterId, { type: "freelens:combined:ping" });
    }

    return () => {
      stopFollowing();
      stopListening();

      for (const [clusterId, watchId] of this.watchIds) {
        this.dependencies.frames.post(clusterId, { type: "freelens:combined:unwatch", watchId });
      }

      this.watchIds.clear();
    };
  }

  private follow(
    wanted: { kind: CombinedKindId; namespaces: readonly string[] | null; clusterIds: string[] },
    previous: { kind: CombinedKindId; namespaces: readonly string[] | null; clusterIds: string[] } | undefined,
  ) {
    const sameRows =
      previous && previous.kind === wanted.kind && compareStructural(previous.namespaces, wanted.namespaces);

    for (const clusterId of [...this.watchIds.keys()]) {
      if (!wanted.clusterIds.includes(clusterId)) {
        this.unwatch(clusterId);
        this.rows.drop(clusterId);
      }
    }

    // Rows of another kind cannot stay. Rows of other namespaces can, until the reset each cluster
    // sends replaces them: the list keeps to the namespaces selected meanwhile, without going blank.
    if (previous && previous.kind !== wanted.kind) {
      this.rows.clear();
    }

    for (const clusterId of wanted.clusterIds) {
      if (this.listening.has(clusterId) && (!sameRows || !this.watchIds.has(clusterId))) {
        this.watch(clusterId);
      }
    }
  }

  private watch(clusterId: string) {
    const watchId = ++lastWatchId;

    this.watchIds.set(clusterId, watchId);
    const namespaces = this.dependencies.namespaces();

    // A copy: an observable array cannot be cloned to another frame.
    this.dependencies.frames.post(clusterId, {
      type: "freelens:combined:watch",
      watchId,
      kind: this.dependencies.kind(),
      namespaces: namespaces && [...namespaces],
    });
  }

  private unwatch(clusterId: string) {
    const watchId = this.watchIds.get(clusterId);

    if (watchId !== undefined) {
      this.watchIds.delete(clusterId);
      this.dependencies.frames.post(clusterId, { type: "freelens:combined:unwatch", watchId });
    }
  }

  receive({ source, data }: Pick<MessageEvent, "source" | "data">) {
    if (!isCombinedMessage(data)) {
      return;
    }

    const clusterId = this.dependencies.frames.clusterIdOf(source);

    if (!clusterId) {
      return;
    }

    const message = data as FromClusterFrame;

    switch (message.type) {
      case "freelens:combined:hello":
        this.listening.add(clusterId);
        this.dependencies.onHello?.(clusterId);

        if (this.dependencies.clusterIds().includes(clusterId)) {
          this.watch(clusterId);
        }

        return;
      case "freelens:combined:namespaces":
        return action(() => this.namespacesOf.set(clusterId, message.names))();
      case "freelens:combined:rows":
        if (this.watchIds.get(clusterId) === message.watchId) {
          this.rows.apply(clusterId, message);
        }

        return;
      case "freelens:combined:details-closed":
        return this.dependencies.onDetailsClosed?.(clusterId);
    }
  }
}
