/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { compareStructural, reaction } from "mobx";
import { isFullyLoaded } from "../../../../common/k8s-api/is-fully-loaded";
import { isCombinedMessage } from "../../common/combined-protocol";
import { findingRow, kubeCombinedKinds, kubeRow } from "./combined-kinds";

import type { KubeObject } from "@freelensapp/kube-object";

import type { Finding } from "../../../cluster-checks/common/finding";
import type { CombinedKindId, CombinedRow, FromClusterFrame, ToClusterFrame } from "../../common/combined-protocol";
import type { KubeCombinedKind, RowContext } from "./combined-kinds";

/** What the publisher reads of a store of the cluster's frame. */
export interface PublishedStore {
  readonly items: readonly KubeObject[];
  readonly isLoaded: boolean;
  /** Whether a load is in flight, so that a load that ended without a failure can end the one before it. */
  readonly isLoading: boolean;
}

export interface CombinedPublisherDependencies {
  /** Sends to the root frame. */
  post: (message: FromClusterFrame) => void;
  storeOf: (kind: CombinedKindId) => PublishedStore | undefined;
  /**
   * Loads and watches the store in these namespaces, or in those the frame's own views select when
   * `null`, until the returned function is called.
   */
  subscribe: (
    kind: CombinedKindId,
    namespaces: readonly string[] | null,
    onLoadFailure: (error: unknown) => void,
  ) => () => void;
  /** The namespaces of the cluster the user may see. */
  allNamespaces: () => readonly string[];
  /** Whether `allNamespaces` is the whole list, rather than what is known before the namespaces load. */
  namespacesKnown: () => boolean;
  /** Whether the frame's own views select every namespace, as the Combined view wants them. */
  selectsEveryNamespace: () => boolean;
  findings: {
    /** Runs the checks until the returned function is called. */
    run: () => () => void;
    current: () => readonly Finding[];
    isLoaded: () => boolean;
    titleOf: (checkId: string) => string;
  };
  showDetails: (selfLink: string | null) => void;
  open: (path: string) => void;
  /** Leaves the details page for the start of the frame, when it is on it. */
  leave: () => void;
  /**
   * How long changes gather before they are sent: the stores apply watch events
   * in batches of their own, and a batch to the root costs a copy across processes.
   */
  readonly batchDelayMs?: number;
}

const defaultBatchDelayMs = 500;

interface Watch {
  readonly dispose: () => void;
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);

/**
 * The side of a cluster's frame in a Combined multiview: it answers the root
 * frame's watches with the rows of its cluster, sending only the objects that
 * changed since the last batch. An object of a store is replaced, never
 * changed in place, so a changed object is one that is no longer the same.
 */
export class CombinedPublisher {
  private readonly watches = new Map<number, Watch>();
  private readonly rowNumbers = new Map<string, number>();
  private readonly rowContext: RowContext = {
    rowNumber: (uid) => {
      let number = this.rowNumbers.get(uid);

      if (number === undefined) {
        number = this.rowNumbers.size + 1;
        this.rowNumbers.set(uid, number);
      }

      return number;
    },
  };
  private stopNamespaces?: () => void;

  constructor(private readonly dependencies: CombinedPublisherDependencies) {}

  /** Says hello, so that a view that is already open asks again for what it shows. */
  start() {
    this.dependencies.post({ type: "freelens:combined:hello" });
  }

  stop() {
    for (const watch of this.watches.values()) {
      watch.dispose();
    }

    this.watches.clear();
    this.stopNamespaces?.();
    this.stopNamespaces = undefined;
  }

  receive(message: unknown) {
    if (!isCombinedMessage(message)) {
      return;
    }

    const request = message as ToClusterFrame;

    switch (request.type) {
      case "freelens:combined:ping":
        return this.dependencies.post({ type: "freelens:combined:hello" });
      case "freelens:combined:watch":
        this.publishNamespaces();

        return this.watch(request.watchId, request.kind, request.namespaces);
      case "freelens:combined:unwatch":
        this.watches.get(request.watchId)?.dispose();
        this.watches.delete(request.watchId);

        if (this.watches.size === 0) {
          this.stopNamespaces?.();
          this.stopNamespaces = undefined;
        }

        return;
      case "freelens:combined:details":
        return this.dependencies.showDetails(request.selfLink);
      case "freelens:combined:open":
        return this.dependencies.open(request.path);
      case "freelens:combined:leave":
        return this.dependencies.leave();
    }
  }

  private publishNamespaces() {
    this.stopNamespaces ??= reaction(
      () => [...this.dependencies.allNamespaces()].sort(),
      (names) => this.dependencies.post({ type: "freelens:combined:namespaces", names }),
      { fireImmediately: true, equals: compareStructural },
    );
  }

  private watch(watchId: number, kindId: CombinedKindId, namespaces: readonly string[] | null) {
    this.watches.get(watchId)?.dispose();

    const kind = kubeCombinedKinds.find(({ id }) => id === kindId);
    const inNamespaces = namespaces && new Set(namespaces);
    const send = (batch: Omit<Extract<FromClusterFrame, { type: "freelens:combined:rows" }>, "type" | "watchId">) =>
      this.dependencies.post({ type: "freelens:combined:rows", watchId, ...batch });

    if (kindId === "findings") {
      this.watches.set(watchId, this.watchFindings(inNamespaces, send));

      return;
    }

    const store = this.dependencies.storeOf(kindId);

    if (!kind || !store) {
      send({ reset: true, upserts: [], removals: [], loaded: true, error: "This cluster does not serve this kind." });
      this.watches.set(watchId, { dispose: () => {} });

      return;
    }

    // The namespaces asked for may be other ones than the frame has selected
    const isLoaded = () => (namespaces ? store.isLoaded : isFullyLoaded(store));
    let error: string | undefined;
    let failedThisLoad = false;
    const onLoadFailure = (failure: unknown) => {
      error = messageOf(failure);
      failedThisLoad = true;
      send({ reset: false, upserts: [], removals: [], loaded: isLoaded(), error });
    };
    // A failure stands until the kind loads again without one: then the view is told it is gone.
    const stopWatchingLoads = reaction(
      () => store.isLoading,
      (isLoading) => {
        if (isLoading) {
          failedThisLoad = false;
        } else if (error !== undefined && !failedThisLoad) {
          error = undefined;
          send({ reset: false, upserts: [], removals: [], loaded: isLoaded(), error });
        }
      },
    );
    const unsubscribe = namespaces
      ? this.dependencies.subscribe(kindId, namespaces, onLoadFailure)
      : this.subscribeEveryNamespace(kindId, onLoadFailure);
    const stopDiffing = this.diffInto(
      () => store.items.filter((object) => !inNamespaces || inNamespaces.has(object.getNs() ?? "")),
      isLoaded,
      (object) => kubeRow(kind as KubeCombinedKind, object, this.rowContext),
      (batch) => send({ ...batch, error }),
      // A load makes every object anew: one of the same version is the same.
      (a, b) => a === b || (Boolean(a.getResourceVersion()) && a.getResourceVersion() === b.getResourceVersion()),
    );

    this.watches.set(watchId, {
      dispose: () => {
        stopWatchingLoads();
        stopDiffing();
        unsubscribe();
      },
    });
  }

  /**
   * Loads the kind in every namespace of the cluster, once the namespaces are
   * known, and again in all of them when one appears: a user who may not list
   * cluster-wide loads and watches one namespace at a time. A store keeps one
   * set of loaded namespaces, so it is loaded by one subscription: the one the
   * frame's views and checks share, when they select every namespace too.
   */
  private subscribeEveryNamespace(kind: CombinedKindId, onLoadFailure: (error: unknown) => void) {
    let covered: ReadonlySet<string> = new Set();
    let shared = false;
    let unsubscribe: (() => void) | undefined;
    const stopFollowing = reaction(
      () =>
        this.dependencies.namespacesKnown()
          ? { names: [...this.dependencies.allNamespaces()], selected: this.dependencies.selectsEveryNamespace() }
          : undefined,
      (wanted) => {
        if (!wanted || (wanted.selected === shared && wanted.names.every((name) => covered.has(name)))) {
          return;
        }

        const previous = unsubscribe;

        covered = new Set(wanted.names);
        shared = wanted.selected;
        unsubscribe = this.dependencies.subscribe(kind, shared ? null : wanted.names, onLoadFailure);
        previous?.();
      },
      { fireImmediately: true, equals: compareStructural },
    );

    return () => {
      stopFollowing();
      unsubscribe?.();
    };
  }

  private watchFindings(
    inNamespaces: ReadonlySet<string> | null,
    send: (batch: Omit<Extract<FromClusterFrame, { type: "freelens:combined:rows" }>, "type" | "watchId">) => void,
  ): Watch {
    const { findings } = this.dependencies;
    const stopRunning = findings.run();
    const stopDiffing = this.diffInto(
      () =>
        findings
          .current()
          .filter((finding) => !inNamespaces || !finding.namespace || inNamespaces.has(finding.namespace)),
      () => findings.isLoaded(),
      (finding) => findingRow(finding, findings.titleOf(finding.checkId)),
      send,
      // Each run of the checks makes its findings anew: one that says the same is the same.
      (a, b) => a.severity === b.severity && a.message === b.message,
    );

    return {
      dispose: () => {
        stopDiffing();
        stopRunning();
      },
    };
  }

  /**
   * Sends the rows of what `current` holds: all of them first, then, at most
   * every `batchDelayMs`, those of the sources that are new or not the same
   * as before, and the ids of those gone.
   */
  private diffInto<Source extends object>(
    current: () => readonly Source[],
    isLoaded: () => boolean,
    toRow: (source: Source) => CombinedRow,
    send: (batch: { reset: boolean; upserts: CombinedRow[]; removals: string[]; loaded: boolean }) => void,
    isSame: (a: Source, b: Source) => boolean = (a, b) => a === b,
  ) {
    let sent = new Map<string, { source: Source; uid: string }>();
    let first = true;
    let wasLoaded = false;
    const keyOf = new WeakMap<Source, string>();

    return reaction(
      () => ({ sources: current(), loaded: isLoaded() }),
      ({ sources, loaded }) => {
        const next = new Map<string, { source: Source; uid: string }>();
        const upserts: CombinedRow[] = [];

        for (const source of sources) {
          let uid = keyOf.get(source);
          let row: CombinedRow | undefined;

          if (uid === undefined) {
            row = toRow(source);
            uid = row.uid;
            keyOf.set(source, uid);
          }

          const before = sent.get(uid)?.source;

          if (!before || !isSame(before, source)) {
            upserts.push(row ?? toRow(source));
          }

          next.set(uid, { source, uid });
        }

        const removals = first ? [] : [...sent.keys()].filter((uid) => !next.has(uid));

        if (first || upserts.length || removals.length || loaded !== wasLoaded) {
          send({ reset: first, upserts, removals, loaded });
        }

        first = false;
        wasLoaded = loaded;
        sent = next;
      },
      { fireImmediately: true, delay: this.dependencies.batchDelayMs ?? defaultBatchDelayMs },
    );
  }
}
