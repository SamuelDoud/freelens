/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { action, observable } from "mobx";
import { CombinedItem } from "./combined-item";

import type { CombinedRow } from "../../common/combined-protocol";

/** How far one cluster of a Combined list has come. */
export interface ClusterRowsState {
  readonly loaded: boolean;
  readonly error?: string;
  readonly count: number;
}

export interface CombinedRowsBatch {
  readonly reset: boolean;
  readonly upserts: readonly CombinedRow[];
  readonly removals: readonly string[];
  readonly loaded: boolean;
  readonly error?: string;
}

export interface CombinedRowsDependencies {
  readonly clusterName: (clusterId: string) => string;
  /** When a row was created, for the age column, which kinds keep in different cells. */
  readonly createdOf: (row: CombinedRow) => number | undefined;
  /**
   * How long batches gather before the list sees them: each cluster's frame
   * sends its own, and the list sorts and renders once for all that came meanwhile.
   */
  readonly publishDelayMs?: number;
  readonly setTimeout?: (callback: () => void, ms: number) => unknown;
}

const defaultPublishDelayMs = 250;

/**
 * The rows of the clusters of a Combined list, merged. Each cluster's rows
 * are kept in a map of their own, changed only by the batches its frame
 * sends; the list gets one new array when something changed, at most every
 * `publishDelayMs`. A cluster that is slow or gone keeps the rows it had,
 * and holds up none of the others.
 */
export class CombinedRows {
  private readonly clusters = new Map<string, Map<string, CombinedItem>>();
  private readonly itemsBox = observable.box<CombinedItem[]>([], { deep: false });
  readonly states = observable.map<string, ClusterRowsState>({}, { deep: false });
  private publishScheduled = false;

  constructor(private readonly dependencies: CombinedRowsDependencies) {}

  /** Replaced, never changed in place. */
  get items(): CombinedItem[] {
    return this.itemsBox.get();
  }

  stateOf(clusterId: string): ClusterRowsState | undefined {
    return this.states.get(clusterId);
  }

  apply(clusterId: string, batch: CombinedRowsBatch) {
    let rows = this.clusters.get(clusterId);

    if (!rows || batch.reset) {
      rows = new Map();
      this.clusters.set(clusterId, rows);
    }

    const clusterName = this.dependencies.clusterName(clusterId);

    for (const uid of batch.removals) {
      rows.delete(uid);
    }

    for (const row of batch.upserts) {
      rows.set(row.uid, new CombinedItem(clusterId, clusterName, row, this.dependencies.createdOf(row)));
    }

    this.setState(clusterId, { loaded: batch.loaded, error: batch.error, count: rows.size });
    this.schedulePublish();
  }

  /** Drops the rows of a cluster that the list no longer shows. */
  drop(clusterId: string) {
    if (this.clusters.delete(clusterId)) {
      this.schedulePublish();
    }

    action(() => this.states.delete(clusterId))();
  }

  /** Drops every row, for another kind. */
  clear() {
    this.clusters.clear();
    action(() => {
      this.states.clear();
      this.itemsBox.set([]);
    })();
  }

  private setState(clusterId: string, state: ClusterRowsState) {
    const previous = this.states.get(clusterId);

    if (
      !previous ||
      previous.loaded !== state.loaded ||
      previous.error !== state.error ||
      previous.count !== state.count
    ) {
      action(() => this.states.set(clusterId, state))();
    }
  }

  private schedulePublish() {
    if (this.publishScheduled) {
      return;
    }

    this.publishScheduled = true;

    const schedule = this.dependencies.setTimeout ?? ((callback, ms) => globalThis.setTimeout(callback, ms));

    schedule(() => {
      this.publishScheduled = false;
      this.publish();
    }, this.dependencies.publishDelayMs ?? defaultPublishDelayMs);
  }

  /** Makes the array the list sees, from the rows of every cluster. */
  publish() {
    const items: CombinedItem[] = [];

    for (const rows of this.clusters.values()) {
      for (const item of rows.values()) {
        items.push(item);
      }
    }

    action(() => this.itemsBox.set(items))();
  }
}
