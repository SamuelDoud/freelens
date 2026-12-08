/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { action, computed, observable } from "mobx";
import { NameSelection } from "../../../../renderer/components/namespaces/name-selection";
import { namespaceSelectFilterModelFor } from "../../../../renderer/components/namespaces/namespace-select-filter-model/namespace-select-filter-model";
import { combinedKindOf } from "./combined-kinds";
import { CombinedSession } from "./combined-session";

import type { IsSelectionModifierKey } from "../../../../renderer/components/namespaces/namespace-select-filter-model/is-selection-modifier-key.injectable";
import type { CombinedKindId } from "../../common/combined-protocol";
import type { CombinedFilters } from "./combined-filters.injectable";
import type { CombinedItem } from "./combined-item";
import type { CombinedKind } from "./combined-kinds";
import type { CombinedFrames } from "./combined-session";

/** What the pane beside the list shows: an object's details, or a cluster's own view. */
export type CombinedPane =
  | {
      readonly kind: "details";
      readonly clusterId: string;
      readonly selfLink: string;
      readonly title: string;
      /** The id of the row, to mark it in the list. */
      readonly itemId: string;
    }
  | { readonly kind: "cluster"; readonly clusterId: string };

export interface CombinedViewModelDependencies {
  readonly frames: CombinedFrames;
  readonly filters: CombinedFilters;
  /** The clusters of the multiview that exist, in its order. */
  readonly clusterIds: () => readonly string[];
  readonly clusterName: (clusterId: string) => string;
  /** Whether a cluster is connected, so that its frame can list it. */
  readonly isConnected: (clusterId: string) => boolean;
  /**
   * Whether a connected cluster answers: false while it connects, or after it stopped answering. Its
   * frame has loaded either way, so its rows say nothing about the cluster itself.
   */
  readonly isReachable: (clusterId: string) => boolean;
  /** The clusters left out because another of the multiview is the same cluster as the same user. */
  readonly duplicates: () => ReadonlySet<string>;
  readonly isSelectionModifierKey: IsSelectionModifierKey;
}

/**
 * The state of a Combined multiview: the kind listed, the Cluster and the
 * Namespace filters, the rows, and the pane beside the list.
 */
export class CombinedViewModel {
  readonly clusters: NameSelection;
  readonly namespaces: NameSelection;
  readonly session: CombinedSession;
  readonly clusterFilter;
  readonly namespaceFilter;
  private readonly paneBox = observable.box<CombinedPane | undefined>(undefined, { deep: false });

  constructor(private readonly dependencies: CombinedViewModelDependencies) {
    const { filters } = dependencies;

    this.clusters = new NameSelection(filters.clusters, dependencies.clusterIds);
    this.session = new CombinedSession({
      frames: dependencies.frames,
      clusterName: dependencies.clusterName,
      clusterIds: () => this.listedClusterIds,
      namespaces: () => (this.kind.namespaced && this.namespaces.stored.length ? this.namespaces.stored : null),
      kind: () => filters.kind(),
      onDetailsClosed: () => this.closePane(),
      // A frame not shown in the pane rests on its empty details page, where its own view
      // loads nothing besides what the list asks of it.
      onHello: (clusterId) => {
        if (this.paneBox.get()?.clusterId !== clusterId) {
          dependencies.frames.post(clusterId, { type: "freelens:combined:details", selfLink: null });
        }
      },
    });
    this.namespaces = new NameSelection(filters.namespaces, () => this.session.allNamespaces);
    this.clusterFilter = namespaceSelectFilterModelFor({
      context: this.clusters.context,
      namespaceStore: this.clusters,
      isSelectionModifierKey: dependencies.isSelectionModifierKey,
      presentation: {
        allLabel: "All Clusters",
        icon: "device_hub",
        labelOf: (clusterId) => dependencies.clusterName(clusterId),
        testIdPrefix: "cluster-select-filter-option",
      },
    });
    this.namespaceFilter = namespaceSelectFilterModelFor({
      context: this.namespaces.context,
      namespaceStore: this.namespaces,
      isSelectionModifierKey: dependencies.isSelectionModifierKey,
    });
  }

  @computed get kind(): CombinedKind {
    return combinedKindOf(this.dependencies.filters.kind());
  }

  setKind(kind: CombinedKindId) {
    this.dependencies.filters.setKind(kind);
  }

  /** The clusters whose rows are listed: selected, connected, and no duplicate of another. */
  @computed get listedClusterIds(): string[] {
    const duplicates = this.dependencies.duplicates();

    return this.clusters.contextNames.filter(
      (clusterId) => this.dependencies.isConnected(clusterId) && !duplicates.has(clusterId),
    );
  }

  /** Whether a cluster's own view can open in the pane: it is connected, and no duplicate. */
  canOpen(clusterId: string): boolean {
    return this.dependencies.isConnected(clusterId) && !this.dependencies.duplicates().has(clusterId);
  }

  /** What the chip of a cluster says, and how it looks: the state of the cluster before the count of its rows. */
  chipOf(clusterId: string): { label: string; muted: boolean; failed: boolean; canConnect: boolean } {
    const { dependencies } = this;
    const isDuplicate = dependencies.duplicates().has(clusterId);
    const exists = dependencies.clusterIds().includes(clusterId);
    const selected = this.clusters.contextNames.includes(clusterId);
    const state = this.session.rows.stateOf(clusterId);
    const connected = exists && dependencies.isConnected(clusterId);
    const label = !exists
      ? "removed"
      : isDuplicate
        ? "same as another"
        : !connected
          ? "disconnected"
          : !selected
            ? "filtered out"
            : !dependencies.isReachable(clusterId)
              ? "connecting…"
              : state?.error
                ? state.error
                : state?.loaded
                  ? `${state.count}`
                  : "loading…";

    return {
      label,
      muted: !selected || !connected || isDuplicate || !dependencies.isReachable(clusterId),
      failed: Boolean(selected && connected && state?.error),
      canConnect: exists && !connected && !isDuplicate,
    };
  }

  /** The rows of the listed clusters in the selected namespaces. */
  @computed get items(): CombinedItem[] {
    const listed = new Set(this.listedClusterIds);
    const namespaces =
      this.kind.namespaced && !this.namespaces.areAllSelectedImplicitly && new Set(this.namespaces.selected);

    return this.session.rows.items.filter(
      (item) =>
        listed.has(item.clusterId) && (!namespaces || !item.row.namespace || namespaces.has(item.row.namespace)),
    );
  }

  /** Whether the list has something to show: a listed cluster has loaded, or none is left to wait for. */
  @computed get isLoaded(): boolean {
    const states = this.listedClusterIds.map((clusterId) => this.session.rows.stateOf(clusterId));

    return states.length === 0 || states.some((state) => state?.loaded) || states.every((state) => state?.error);
  }

  get pane(): CombinedPane | undefined {
    return this.paneBox.get();
  }

  @action showDetails(item: CombinedItem) {
    const previous = this.paneBox.get();

    if (previous && previous.clusterId !== item.clusterId) {
      this.dependencies.frames.post(previous.clusterId, { type: "freelens:combined:details", selfLink: null });
    }

    this.paneBox.set({
      kind: "details",
      clusterId: item.clusterId,
      selfLink: item.selfLink,
      title: `${item.clusterName} · ${item.getName()}`,
      itemId: item.getId(),
    });
    // The object is the row's, and goes to the frame of the row's cluster: no other cluster sees it.
    this.dependencies.frames.post(item.clusterId, { type: "freelens:combined:details", selfLink: item.selfLink });
  }

  /** Shows a cluster's own view beside the list, at one of its pages, for the kinds the list does not have. */
  @action openCluster(clusterId: string, path = "/") {
    const previous = this.paneBox.get();

    if (previous?.kind === "details") {
      this.dependencies.frames.post(previous.clusterId, { type: "freelens:combined:details", selfLink: null });
    }

    this.paneBox.set({ kind: "cluster", clusterId });
    this.dependencies.frames.post(clusterId, { type: "freelens:combined:open", path });
  }

  @action closePane() {
    const pane = this.paneBox.get();

    if (pane) {
      this.dependencies.frames.post(pane.clusterId, { type: "freelens:combined:details", selfLink: null });
    }

    this.paneBox.set(undefined);
  }

  start(): () => void {
    return this.session.start();
  }
}
