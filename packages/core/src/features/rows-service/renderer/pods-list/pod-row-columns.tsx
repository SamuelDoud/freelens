/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getConvertedParts } from "@freelensapp/utilities";
import { kebabCase } from "es-toolkit";
import { Badge } from "../../../../renderer/components/badge";
import { KubeObjectAge } from "../../../../renderer/components/kube-object/age";
import { NamespaceSelectBadge } from "../../../../renderer/components/namespaces/namespace-select-badge";
import { StatusBrick } from "../../../../renderer/components/status-brick";
import { WithTooltip } from "../../../../renderer/components/with-tooltip";
import { COLUMN_PRIORITY } from "../../../../renderer/components/workloads-pods/columns/column-priority";
import { formatPodResource } from "../../../../renderer/components/workloads-pods/columns/pods-resource-column";
import { podRowCell } from "./pod-row-item";
import { PodRowUsageCell } from "./pod-row-usage-cell";

import type { TableCellProps } from "@freelensapp/list-layout";
import type { StrictReactNode } from "@freelensapp/utilities";

import type { PodResourceColumnId } from "../../../../renderer/components/workloads-pods/columns/pods-resource-column";
import type { PodRowItem } from "./pod-row-item";

export interface PodRowColumn {
  id: string;
  priority: number;
  header: TableCellProps;
  content: (item: PodRowItem) => StrictReactNode | TableCellProps;
  sortingCallBack: (item: PodRowItem) => undefined | string | number | (string | number)[];
}

const header = (id: string, title: string, className = id): TableCellProps => ({
  title,
  className,
  sortBy: id,
  id,
});

const resourceColumn = (id: PodResourceColumnId, title: string, priority: number, cell: number): PodRowColumn => ({
  id,
  priority,
  header: header(id, title),
  content: (item) => formatPodResource(id, (item.cells[cell] as number | null) ?? undefined) ?? "—",
  // Pods without the amount sort first, as in the Pods list
  sortingCallBack: (item) => (item.cells[cell] as number | null) ?? -1,
});

/**
 * The columns of the Pods list that a row can fill, with the headers, ids,
 * priorities and sort keys of the list that is built from full pods. The usage
 * columns read metrics-server through the pod store, which the list sorts by too.
 * Missing: the warning, ports, IP and logs columns, which need the full pod or its events.
 */
const unsortedColumns: PodRowColumn[] = [
  {
    id: "name",
    priority: COLUMN_PRIORITY.NAME,
    header: header("name", "Name"),
    content: (item) => <WithTooltip>{item.getName()}</WithTooltip>,
    sortingCallBack: (item) => getConvertedParts(item.getName()),
  },
  {
    id: "namespace",
    priority: COLUMN_PRIORITY.NAMESPACE,
    header: header("namespace", "Namespace"),
    content: (item) => <NamespaceSelectBadge key="namespace" namespace={item.getNs()} />,
    sortingCallBack: (item) => item.getNs(),
  },
  {
    id: "containers",
    priority: COLUMN_PRIORITY.CONTAINERS,
    header: header("containers", "Containers"),
    content: (item) => (
      <>
        {item.containers.map(([name, className, detail]) => (
          <StatusBrick
            key={name}
            className={className}
            tooltip={{
              formatters: { tableView: true, nowrap: true },
              children: detail ? (
                <div className="title">
                  {name} <span className="text-secondary">{detail}</span>
                </div>
              ) : (
                <></>
              ),
            }}
          />
        ))}
      </>
    ),
    sortingCallBack: (item) => item.containers.length,
  },
  resourceColumn("cpuRequest", "CPU request", COLUMN_PRIORITY.CPU_REQUEST, podRowCell.cpuRequest),
  resourceColumn("cpuLimit", "CPU limit", COLUMN_PRIORITY.CPU_LIMIT, podRowCell.cpuLimit),
  resourceColumn("memoryRequest", "Memory request", COLUMN_PRIORITY.MEMORY_REQUEST, podRowCell.memoryRequest),
  resourceColumn("memoryLimit", "Memory limit", COLUMN_PRIORITY.MEMORY_LIMIT, podRowCell.memoryLimit),
  {
    id: "cpuUsage",
    priority: COLUMN_PRIORITY.CPU_USAGE,
    header: header("cpuUsage", "CPU", "cpu"),
    content: (item) => <PodRowUsageCell item={item} kind="cpu" />,
    // Sorted by the list, which knows the metrics
    sortingCallBack: () => 0,
  },
  {
    id: "memoryUsage",
    priority: COLUMN_PRIORITY.MEMORY_USAGE,
    header: header("memoryUsage", "Memory", "memory"),
    content: (item) => <PodRowUsageCell item={item} kind="memory" />,
    sortingCallBack: () => 0,
  },
  {
    id: "restarts",
    priority: COLUMN_PRIORITY.RESTARTS,
    header: header("restarts", "Restarts"),
    content: (item) => item.restarts,
    sortingCallBack: (item) => item.restarts,
  },
  {
    id: "owners",
    priority: COLUMN_PRIORITY.OWNERS,
    header: header("owners", "Controlled By"),
    // The row has the kind and name of an owner, not the API version a link needs
    content: (item) =>
      item.owners.map(([kind, name]) => (
        <Badge flat key={name} className="owner" tooltip={name}>
          {kind}
        </Badge>
      )),
    sortingCallBack: (item) => item.owners.map(([kind]) => kind),
  },
  {
    id: "node",
    priority: COLUMN_PRIORITY.NODE,
    header: header("node", "Node"),
    content: (item) => <WithTooltip>{item.node}</WithTooltip>,
    sortingCallBack: (item) => item.node,
  },
  {
    id: "qos",
    priority: COLUMN_PRIORITY.QOS,
    header: header("qos", "QoS"),
    content: (item) => item.qos,
    sortingCallBack: (item) => item.qos,
  },
  {
    id: "age",
    priority: COLUMN_PRIORITY.AGE,
    header: header("age", "Age"),
    content: (item) => <KubeObjectAge key="age" object={item.creationObject} />,
    sortingCallBack: (item) => -item.created,
  },
  {
    id: "status",
    priority: COLUMN_PRIORITY.STATUS,
    header: header("status", "Status"),
    content: (item) => ({ title: item.status, className: kebabCase(item.status) }),
    sortingCallBack: (item) => item.status,
  },
];

export const podRowColumns: PodRowColumn[] = unsortedColumns.sort((a, b) => b.priority - a.priority);
