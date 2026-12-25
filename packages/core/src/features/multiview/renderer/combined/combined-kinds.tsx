/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { formatDuration, getConvertedParts } from "@freelensapp/utilities";
import { kebabCase } from "es-toolkit";
import { Badge, BadgeBoolean } from "../../../../renderer/components/badge";
import { ReactiveDuration } from "../../../../renderer/components/duration/reactive-duration";
import { WithTooltip } from "../../../../renderer/components/with-tooltip";
import { getStatusClass, getStatusText } from "../../../../renderer/components/workloads-jobs/jobs";
import { podResourceColumnIds } from "../../../../renderer/components/workloads-pods/columns/pods-resource-column";
import { podRowColumns } from "../../../rows-service/renderer/pods-list/pod-row-columns";
import { podRowCell } from "../../../rows-service/renderer/pods-list/pod-row-item";
import { podRowCellsOf } from "./pod-row-cells";

import type {
  CronJob,
  DaemonSet,
  Deployment,
  Job,
  KubeEvent,
  KubeObject,
  Namespace,
  Node,
  Pod,
  ReplicaSet,
  StatefulSet,
} from "@freelensapp/kube-object";
import type { TableCellProps } from "@freelensapp/list-layout";
import type { StrictReactNode } from "@freelensapp/utilities";

import type { Finding } from "../../../cluster-checks/common/finding";
import type { CombinedKindId, CombinedRow } from "../../common/combined-protocol";
import type { CombinedItem } from "./combined-item";

export type SortValue = undefined | string | number | (string | number)[];

/** A column of a Combined list, over the compact row of an object. */
export interface CombinedColumn {
  readonly id: string;
  readonly title: string;
  readonly className?: string;
  readonly content: (item: CombinedItem) => StrictReactNode | TableCellProps;
  readonly sortValue?: (item: CombinedItem) => SortValue;
  /** What the quick search looks in, beyond the name, the namespace and the cluster. */
  readonly searchTexts?: (item: CombinedItem) => readonly string[];
}

/** What a cluster's frame needs besides the object to make its row: the number of a pod's row. */
export interface RowContext {
  readonly rowNumber: (uid: string) => number;
}

/** A kind the Combined view lists: how its frame makes rows, and how the root frame shows them. */
export interface CombinedKind {
  readonly id: CombinedKindId;
  readonly title: string;
  readonly icon: string;
  readonly namespaced: boolean;
  /** The path of the kind's list in a cluster's own frame. */
  readonly clusterPath: string;
  /** The class of the kind's own list, whose stylesheet sizes the columns. */
  readonly className: string;
  readonly columns: readonly CombinedColumn[];
  readonly defaultHiddenColumns?: readonly string[];
  /** Whether a row has an age, created at the time in its first cell. */
  readonly hasAge: boolean;
}

/** The kinds whose rows are made from Kubernetes objects, with the function that makes them. */
export interface KubeCombinedKind<Object extends KubeObject = KubeObject> extends CombinedKind {
  readonly toCells: (object: Object, context: RowContext) => readonly unknown[];
}

export const kubeRow = <Object extends KubeObject>(
  kind: KubeCombinedKind<Object>,
  object: Object,
  context: RowContext,
): CombinedRow => ({
  uid: object.getId(),
  name: object.getName(),
  namespace: object.getNs(),
  selfLink: object.selfLink,
  cells: kind.toCells(object, context),
});

const created = (object: KubeObject) => object.getCreationTimestamp();

const number = (id: string, title: string, cell: number): CombinedColumn => ({
  id,
  title,
  className: id,
  content: (item) => item.cell<number>(cell),
  sortValue: (item) => item.cell<number>(cell),
});

const text = (id: string, title: string, cell: number, className = id): CombinedColumn => ({
  id,
  title,
  className,
  content: (item) => <WithTooltip>{item.cell<string>(cell)}</WithTooltip>,
  sortValue: (item) => item.cell<string>(cell),
  searchTexts: (item) => [item.cell<string>(cell)],
});

const badges = (id: string, title: string, cell: number, className = `${id} scrollable`): CombinedColumn => ({
  id,
  title,
  className,
  content: (item) =>
    item.cell<string[]>(cell).map((label) => <Badge key={label} label={label} tooltip={label} scrollable />),
  sortValue: (item) => item.cell<string[]>(cell).join(","),
  searchTexts: (item) => item.cell<string[]>(cell),
});

const boolean = (id: string, title: string, cell: number): CombinedColumn => ({
  id,
  title,
  className: id,
  content: (item) => <BadgeBoolean value={item.cell<boolean>(cell)} />,
  sortValue: (item) => (item.cell<boolean>(cell) ? 1 : 0),
});

const deployments: KubeCombinedKind<Deployment> = {
  id: "deployments",
  title: "Deployments",
  icon: "apps",
  namespaced: true,
  clusterPath: "/deployments",
  className: "Deployments",
  hasAge: true,
  toCells: (deployment) => [
    created(deployment),
    deployment.status?.readyReplicas ?? 0,
    deployment.getReplicas(),
    deployment.status?.updatedReplicas ?? 0,
    deployment.status?.availableReplicas ?? 0,
    deployment.getConditionsText(),
  ],
  columns: [
    number("ready", "Ready", 1),
    number("desired", "Desired", 2),
    number("updated", "Updated", 3),
    number("available", "Available", 4),
    text("condition", "Conditions", 5, "conditions scrollable"),
  ],
};

const statefulSets: KubeCombinedKind<StatefulSet> = {
  id: "statefulsets",
  title: "Stateful Sets",
  icon: "apps",
  namespaced: true,
  clusterPath: "/statefulsets",
  className: "StatefulSets",
  hasAge: true,
  toCells: (statefulSet) => [created(statefulSet), statefulSet.status?.readyReplicas ?? 0, statefulSet.getReplicas()],
  columns: [number("ready", "Ready", 1), number("desired", "Desired", 2)],
};

const daemonSets: KubeCombinedKind<DaemonSet> = {
  id: "daemonsets",
  title: "Daemon Sets",
  icon: "apps",
  namespaced: true,
  clusterPath: "/daemonsets",
  className: "DaemonSets",
  hasAge: true,
  toCells: (daemonSet) => [
    created(daemonSet),
    daemonSet.status?.desiredNumberScheduled ?? 0,
    daemonSet.status?.currentNumberScheduled ?? 0,
    daemonSet.status?.numberReady ?? 0,
    daemonSet.status?.updatedNumberScheduled ?? 0,
    daemonSet.status?.numberAvailable ?? 0,
    daemonSet.getNodeSelectors(),
  ],
  columns: [
    number("desired", "Desired", 1),
    number("current", "Current", 2),
    number("ready", "Ready", 3),
    number("updated", "Updated", 4),
    number("available", "Available", 5),
    badges("labels", "Node Selector", 6),
  ],
};

const replicaSets: KubeCombinedKind<ReplicaSet> = {
  id: "replicasets",
  title: "Replica Sets",
  icon: "apps",
  namespaced: true,
  clusterPath: "/replicasets",
  className: "ReplicaSets",
  hasAge: true,
  toCells: (replicaSet) => [
    created(replicaSet),
    replicaSet.getDesired(),
    replicaSet.getCurrent(),
    replicaSet.getReady(),
  ],
  columns: [number("desired", "Desired", 1), number("current", "Current", 2), number("ready", "Ready", 3)],
};

const jobs: KubeCombinedKind<Job> = {
  id: "jobs",
  title: "Jobs",
  icon: "apps",
  namespaced: true,
  clusterPath: "/jobs",
  className: "Jobs",
  hasAge: true,
  toCells: (job) => [
    created(job),
    !job.spec.suspend,
    getStatusText(job),
    getStatusClass(job),
    job.getCompletions(),
    job.getDesiredCompletions(),
    job.getParallelism(),
    job.getJobDuration(),
    // Only while it runs: its duration goes on after the row was made
    job.status?.completionTime ? undefined : job.status?.startTime,
  ],
  columns: [
    boolean("resumed", "Resumed", 1),
    {
      id: "status",
      title: "Status",
      className: "status",
      content: (item) => (
        <Badge className={item.cell<string>(3)} label={item.cell<string>(2)} tooltip={item.cell<string>(2)} />
      ),
      sortValue: (item) => item.cell<string>(2),
      searchTexts: (item) => [item.cell<string>(2)],
    },
    number("succeeded", "Succeeded", 4),
    number("completions", "Completions", 5),
    number("parallelism", "Parallelism", 6),
    {
      id: "duration",
      title: "Duration",
      className: "duration",
      content: (item) =>
        item.cell<string | undefined>(8) ? (
          <ReactiveDuration timestamp={item.cell<string>(8)} />
        ) : (
          formatDuration(item.cell<number>(7))
        ),
      sortValue: (item) =>
        item.cell<string | undefined>(8) ? Date.now() - Date.parse(item.cell<string>(8)) : item.cell<number>(7),
    },
  ],
};

const cronJobs: KubeCombinedKind<CronJob> = {
  id: "cronjobs",
  title: "Cron Jobs",
  icon: "apps",
  namespaced: true,
  clusterPath: "/cronjobs",
  className: "CronJobs",
  hasAge: true,
  toCells: (cronJob) => [
    created(cronJob),
    cronJob.isNeverRun() ? "never" : cronJob.getSchedule(),
    cronJob.spec.timeZone ?? "",
    !cronJob.spec.suspend,
    cronJob.status?.active?.length ?? 0,
    cronJob.status?.lastScheduleTime,
  ],
  columns: [
    text("schedule", "Schedule", 1),
    text("timezone", "Timezone", 2),
    boolean("resumed", "Resumed", 3),
    number("active", "Active", 4),
    {
      id: "last-schedule",
      title: "Last schedule",
      className: "last-schedule",
      content: (item) =>
        item.cell<string | undefined>(5) ? <ReactiveDuration timestamp={item.cell<string>(5)} /> : "-",
      // As in the list of one cluster: how long ago, and never first
      sortValue: (item) => (item.cell<string | undefined>(5) ? Date.now() - Date.parse(item.cell<string>(5)) : 0),
    },
  ],
};

const nodes: KubeCombinedKind<Node> = {
  id: "nodes",
  title: "Nodes",
  icon: "storage",
  namespaced: false,
  clusterPath: "/nodes",
  className: "Nodes",
  hasAge: true,
  defaultHiddenColumns: ["internalIp"],
  toCells: (node) => [
    created(node),
    node.getRoleLabelItems(),
    node.getTaints().length,
    node.getKubeletVersion(),
    node.getInternalIP() ?? "",
    !node.isUnschedulable(),
    node.getNodeConditionText(),
  ],
  columns: [
    badges("roles", "Roles", 1, "roles"),
    number("taints", "Taints", 2),
    text("version", "Version", 3),
    text("internalIp", "Internal IP", 4),
    boolean("schedulable", "Schedulable", 5),
    {
      id: "conditions",
      title: "Conditions",
      className: "conditions",
      content: (item) =>
        item
          .cell<string>(6)
          .split(" ")
          .filter(Boolean)
          .map((condition) => (
            <span key={condition} className={kebabCase(condition)}>
              {condition}
            </span>
          )),
      sortValue: (item) => item.cell<string>(6),
      searchTexts: (item) => [item.cell<string>(6)],
    },
  ],
};

const namespaces: KubeCombinedKind<Namespace> = {
  id: "namespaces",
  title: "Namespaces",
  icon: "layers",
  namespaced: false,
  clusterPath: "/namespaces",
  className: "Namespaces",
  hasAge: true,
  toCells: (namespace) => [created(namespace), namespace.getStatus(), namespace.getLabels()],
  columns: [
    badges("labels", "Labels", 2),
    {
      id: "status",
      title: "Status",
      className: "status",
      content: (item) => ({ title: item.cell<string>(1), className: kebabCase(item.cell<string>(1)) }),
      sortValue: (item) => item.cell<string>(1),
      searchTexts: (item) => [item.cell<string>(1)],
    },
  ],
};

const lastSeenOf = (event: KubeEvent) => (event.lastTimestamp ? new Date(event.lastTimestamp).getTime() : 0);

const events: KubeCombinedKind<KubeEvent> = {
  id: "events",
  title: "Events",
  icon: "access_time",
  namespaced: true,
  clusterPath: "/events",
  className: "Events",
  hasAge: true,
  toCells: (event) => [
    created(event),
    event.type ?? "",
    event.message ?? "",
    `${event.involvedObject.kind}: ${event.involvedObject.name}`,
    event.getSource(),
    event.getCount(),
    lastSeenOf(event),
  ],
  columns: [
    {
      id: "type",
      title: "Type",
      className: "type",
      content: (item) => ({ title: item.cell<string>(1), className: kebabCase(item.cell<string>(1)) }),
      sortValue: (item) => item.cell<string>(1),
      searchTexts: (item) => [item.cell<string>(1)],
    },
    text("message", "Message", 2),
    text("object", "Involved Object", 3),
    text("source", "Source", 4),
    number("count", "Count", 5),
    {
      id: "last-seen",
      title: "Last Seen",
      className: "last-seen",
      content: (item) =>
        item.cell<number>(6) ? <ReactiveDuration timestamp={new Date(item.cell<number>(6)).toISOString()} /> : "",
      sortValue: (item) => -item.cell<number>(6),
    },
  ],
};

/** Pods are rows of the rows list, shown with its columns but the namespace's, which the Combined view has its own of. */
const pods: KubeCombinedKind<Pod> = {
  id: "pods",
  title: "Pods",
  icon: "apps",
  namespaced: true,
  clusterPath: "/pods",
  className: "Pods",
  hasAge: false,
  defaultHiddenColumns: ["ip", "node", "qos", ...podResourceColumnIds],
  toCells: (pod, context) => podRowCellsOf(pod, context.rowNumber(pod.getId())),
  columns: podRowColumns
    .filter(({ id }) => id !== "name" && id !== "namespace")
    .map(({ id, header, content, sortingCallBack }) => ({
      id,
      title: String(header.title),
      className: header.className,
      content: (item: CombinedItem) => content(item.podRow),
      sortValue: (item: CombinedItem) => sortingCallBack(item.podRow),
      searchTexts: (item: CombinedItem) => {
        const row = item.podRow;

        return id === "status"
          ? [row.status]
          : id === "node"
            ? [row.node]
            : id === "owners"
              ? row.owners.flatMap(([kind, name]) => [kind, name])
              : id === "containers"
                ? row.containers.map(([name]) => name)
                : [];
      },
    })),
};

/** The check findings of each cluster: one list of them across the clusters. */
export const findingsKind: CombinedKind = {
  id: "findings",
  title: "Checks",
  icon: "fact_check",
  namespaced: true,
  clusterPath: "/checks",
  className: "CombinedFindings",
  hasAge: false,
  columns: [
    {
      id: "severity",
      title: "Severity",
      className: "severity",
      content: (item) => ({ title: item.cell<string>(0), className: item.cell<string>(0) }),
      sortValue: (item) => ["critical", "warning", "info"].indexOf(item.cell<string>(0)),
      searchTexts: (item) => [item.cell<string>(0)],
    },
    text("check", "Check", 2),
    text("kind", "Kind", 3),
    text("message", "Message", 4),
  ],
};

/** A finding as a row; `checkTitle` names its check, which only the cluster's frame knows of a custom one. */
export const findingRow = (finding: Finding, checkTitle: string): CombinedRow => ({
  // A finding is one problem of one object: an object can have the findings of several checks.
  uid: `${finding.checkId}/${finding.uid}`,
  name: finding.name,
  namespace: finding.namespace,
  selfLink: finding.selfLink,
  cells: [finding.severity, finding.checkId, checkTitle, finding.kind, finding.message],
});

export const kubeCombinedKinds = [
  pods,
  deployments,
  statefulSets,
  daemonSets,
  replicaSets,
  jobs,
  cronJobs,
  nodes,
  namespaces,
  events,
] as readonly KubeCombinedKind<any>[];

export const combinedKinds: readonly CombinedKind[] = [...kubeCombinedKinds, findingsKind];

export const combinedKindOf = (id: CombinedKindId): CombinedKind =>
  combinedKinds.find((kind) => kind.id === id) ?? pods;

/** When a row was created, for its age; pods keep it in a cell of their own. */
export const createdOf = (kind: CombinedKind, row: CombinedRow): number | undefined =>
  kind.id === "pods"
    ? (row.cells[podRowCell.created] as number)
    : kind.hasAge
      ? (row.cells[0] as number | undefined)
      : undefined;

/** The name sorts as the lists sort it, by its parts, so that pod-10 comes after pod-9. */
export const nameSortValue = (item: CombinedItem) => getConvertedParts(item.getName());
