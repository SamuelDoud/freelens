/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObjectAge } from "../../../../renderer/components/kube-object/age";
import { WithTooltip } from "../../../../renderer/components/with-tooltip";
import { nameSortValue } from "./combined-kinds";
import styles from "./combined-view.module.scss";

import type { TableCellProps } from "@freelensapp/list-layout";

import type { ListLayoutSearchFilter } from "../../../../renderer/components/item-object-list/list-layout";
import type { TableSortCallbacks } from "../../../../renderer/components/table";
import type { CombinedItem } from "./combined-item";
import type { CombinedKind } from "./combined-kinds";

/** The columns of a kind's Combined list: the name, the cluster and the namespace first, the age last. */
export function columnsOf(kind: CombinedKind) {
  const header: TableCellProps[] = [
    { title: "Name", className: "name", sortBy: "name", id: "name" },
    { title: "Cluster", className: styles.clusterColumn, sortBy: "cluster", id: "cluster" },
    ...(kind.namespaced ? [{ title: "Namespace", className: "namespace", sortBy: "namespace", id: "namespace" }] : []),
    ...kind.columns.map((column) => ({
      title: column.title,
      className: column.className ?? column.id,
      sortBy: column.sortValue ? column.id : undefined,
      id: column.id,
    })),
    ...(kind.hasAge ? [{ title: "Age", className: "age", sortBy: "age", id: "age" }] : []),
  ];
  const sorting: TableSortCallbacks<CombinedItem> = {
    name: nameSortValue,
    cluster: (item) => item.clusterName,
    namespace: (item) => item.getNs(),
    age: (item) => -(item.created ?? 0),
  };

  for (const column of kind.columns) {
    if (column.sortValue) {
      sorting[column.id] = column.sortValue;
    }
  }

  const search: ListLayoutSearchFilter<CombinedItem>[] = [
    (item) => [
      item.getName(),
      item.getNs(),
      item.clusterName,
      ...kind.columns.flatMap((column) => column.searchTexts?.(item) ?? []),
    ],
  ];
  const content = (item: CombinedItem) => [
    <WithTooltip key="name">{item.getName()}</WithTooltip>,
    <span key="cluster" className={styles.clusterName}>
      {item.clusterName}
    </span>,
    ...(kind.namespaced ? [item.getNs()] : []),
    ...kind.columns.map((column) => column.content(item)),
    ...(kind.hasAge ? [<KubeObjectAge key="age" object={item.creationObject} />] : []),
  ];

  return { header, sorting, search, content };
}
