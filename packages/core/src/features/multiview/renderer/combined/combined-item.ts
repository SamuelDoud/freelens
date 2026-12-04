/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { PodRowItem } from "../../../rows-service/renderer/pods-list/pod-row-item";

import type { ItemObject } from "@freelensapp/list-layout";

import type { PodRowCells } from "../../../rows-service/renderer/pods-list/pod-row-item";
import type { CombinedRow } from "../../common/combined-protocol";

/**
 * A row of a Combined list: an object of one of the clusters. A changed object
 * comes as a new row and makes a new item, which the list's caches rely on.
 */
export class CombinedItem implements ItemObject {
  private pod?: PodRowItem;
  private creation?: { metadata: { creationTimestamp: string } };

  constructor(
    readonly clusterId: string,
    readonly clusterName: string,
    readonly row: CombinedRow,
    private readonly createdAt?: number,
  ) {}

  /** Unique across the clusters, which may hold objects of the same uid when they are copies of one another. */
  getId() {
    return `${this.clusterId}/${this.row.uid}`;
  }

  getName() {
    return this.row.name;
  }

  getNs() {
    return this.row.namespace ?? "";
  }

  get selfLink() {
    return this.row.selfLink;
  }

  cell<Value>(index: number): Value {
    return this.row.cells[index] as Value;
  }

  /** The row as the columns of the rows list of pods read it. */
  get podRow(): PodRowItem {
    return (this.pod ??= new PodRowItem(this.row.cells as PodRowCells));
  }

  /** In the shape `KubeObjectAge` reads. */
  get creationObject() {
    return (this.creation ??= {
      metadata: { creationTimestamp: new Date(this.createdAt ?? 0).toISOString() },
    });
  }

  get created() {
    return this.createdAt;
  }
}
