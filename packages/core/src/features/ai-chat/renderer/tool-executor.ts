/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { dump } from "js-yaml";
import {
  anyFieldId,
  createConditionId,
  quantitySearchOperators,
  textSearchOperators,
  timeSearchOperators,
} from "../../advanced-search/common/conditions";
import { redactObjectInPlace, wrapClusterData } from "../common/cluster-data";
import { findAiTool } from "../common/tools";
import {
  describeApiError,
  formatAge,
  formatObjectTable,
  sanitizeObject,
  statusColumns,
  truncate,
  truncateKeepingEnd,
} from "./format";
import {
  apiVersionOf,
  collectionPath,
  namedViewPaths,
  objectPath,
  PathSegmentError,
  pathSegment,
  resolveResource,
  viewPathOf,
} from "./resources";

import type { KubeApiResource } from "../../../common/rbac";
import type { SearchCondition } from "../../advanced-search/common/conditions";
import type { ChangeTarget, ChangeVia } from "../../change-records/common/change-record";
import type { RunAgentChange } from "../../change-records/renderer/agent-change.injectable";
import type { ChangeRequest, PatchType } from "../../change-records/renderer/change-pipeline";
import type { AiToolResult } from "../common/channels";
import type { AiChangeDetails } from "../common/chat-state";
import type { RawObject } from "./format";

// The pod fields whose conditions compare amounts: the restarts, and the resources.
const quantityFieldIds = new Set(["restarts", "cpuRequest", "cpuLimit", "memoryRequest", "memoryLimit"]);

export interface AiKubeClient {
  get: (path: string, query?: Record<string, string | number | boolean>) => Promise<unknown>;
}

export interface AiToolExecutorDependencies {
  knownResources: () => readonly KubeApiResource[];
  kube: AiKubeClient;
  navigate: (path: string) => void;
  showDetails: (selfLink: string) => void;
  currentLocation: () => { pathname: string; search: string };
  namespaces: { selected: () => readonly string[]; allSelected: () => boolean; select: (namespaces: string[]) => void };
  quickSearch: { get: () => string; set: (text: string) => void };
  advancedSearch: {
    get: (viewKey: string) => readonly SearchCondition[];
    set: (viewKey: string, conditions: SearchCondition[]) => void;
  };
  now: () => number;
  /** The Freelens checks; the check tools say they are not available without them. */
  checks?: AiCheckTools;
  /** A nonce for the markers around cluster text, which differs for every result; random unless a test sets it. */
  nonce?: () => string;
  /** Makes a change through the change pipeline: locks, dry run, approval, precondition, record. */
  changes?: RunAgentChange;
  /** A bounded summary of the whole cluster, for writing a skill about it. */
  survey?: () => Promise<string>;
  /** The timeline of what changed; `recent_changes` says it is not available without it. */
  timeline?: AiTimelineTools;
  /** The traffic map; `gateway_route_for` says it is not available without it. */
  trafficMap?: AiTrafficMapTools;
  /** The reachability view; `network_reachability` says it is not available without it. */
  reachability?: AiReachabilityTools;
  /** The Control plane view; `control_plane_health` says it is not available without it. */
  controlPlane?: AiControlPlaneTools;
  /** The GPUs view; `gpu_health` says it is not available without it. */
  gpus?: AiGpuTools;
  /** Load-balancer health; `load_balancer_health` says it is not available without it. */
  loadBalancers?: AiLoadBalancerTools;
}

/** What `load_balancer_health` reads, in the load-balancers feature: the text the model reads. */
export interface AiLoadBalancerTools {
  health: (kind: "Service" | "Ingress" | "Gateway", namespace: string, name: string) => Promise<string>;
}

/** What `gpu_health` reads, in the GPUs feature: the text the model reads. */
export interface AiGpuTools {
  health: (scope: { node?: string; namespace?: string; pod?: string }) => Promise<string>;
}

/** What `network_reachability` reads, in the reachability feature: the text the model reads. */
export interface AiReachabilityTools {
  check: (request: { from: string; to: string; port?: number; protocol?: string }) => Promise<string>;
}

/** What `control_plane_health` reads, in the control-plane feature, and the page's time range. */
export interface AiControlPlaneTools {
  health: (window: string, component?: string) => Promise<string>;
  /** The range the Control plane page shows. */
  range: () => string;
}

/** What `gateway_route_for` reads, in the traffic map feature: the text the model reads. */
export interface AiTrafficMapTools {
  routeFor: (request: {
    host: string;
    path?: string;
    method?: string;
    headers?: Record<string, string>;
  }) => Promise<string>;
}

/** What `recent_changes` reads, in the timeline feature: the text the model reads. */
export interface AiTimelineTools {
  recentChanges: (target: { kind: string; namespace?: string; name: string }, windowMinutes: number) => Promise<string>;
}

/** What the check tools do, in the Checks feature. Each gives the text the model reads. */
export interface AiCheckTools {
  findings: (filter: { severity?: string; namespace?: string; check?: string }) => Promise<string>;
  guide: () => string;
  test: (yaml: string) => Promise<string>;
  propose: (yaml: string) => Promise<string>;
}

/** What a chat decides for each call: whether it may change things, and the user's approval. */
export interface AiToolCallContext {
  allowChanges: () => boolean;
  /** The chat that makes the change, for its record. */
  via: ChangeVia;
  /** Asks the user, with the change's dry run and diff; see `aiChangeApprovalChannel`. */
  approve: (
    description: string,
    details: AiChangeDetails,
    force: boolean,
  ) => Promise<{ approved: boolean; asked: boolean; decidedAt?: string; stopped?: boolean }>;
}

type Args = Record<string, unknown>;

class ToolError extends Error {}

function str(args: Args, key: string, required: true): string;
function str(args: Args, key: string): string | undefined;
function str(args: Args, key: string, required = false): string | undefined {
  const value = args[key];

  if (value === undefined || value === null || value === "") {
    if (required) throw new ToolError(`"${key}" is required.`);

    return undefined;
  }

  if (typeof value !== "string") throw new ToolError(`"${key}" must be a string.`);

  return value;
}

const num = (args: Args, key: string, fallback: number, max: number) => {
  const value = args[key];

  return typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.min(max, Math.floor(value))) : fallback;
};

/** The lowercased values of a comma-separated list, or undefined when there are none. */
const valueSet = (text: string | undefined) => {
  const values = (text ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return values.length > 0 ? new Set(values) : undefined;
};

type Columns = Record<string, string | number>;

// Kinds without a status column of their own (custom resources, APIService, ...) show the
// conditions that hold, which the status filters match the same way.
/** Whether a status ("Ready,SchedulingDisabled" counts as both of its parts) is one of the values. */
const statusIsOneOf = (columns: Columns, values: Set<string>) => {
  const status = String(columns.status ?? columns.conditions ?? "").toLowerCase();

  return values.has(status) || status.split(",").some((part) => values.has(part));
};

/** Fewer ready than wanted ("1/3"), or a node that is not Ready. A pod that ran to the end is done, not unready. */
const isNotReady = (columns: Columns) => {
  if (/^(completed|succeeded)$/i.test(String(columns.status ?? ""))) return false;

  const ready = /^(\d+)\/(\d+)$/.exec(String(columns.ready ?? ""));

  return ready ? Number(ready[1]) < Number(ready[2]) : /^notready/i.test(String(columns.status ?? ""));
};

const createdAt = (object: RawObject) => Date.parse(object.metadata?.creationTimestamp ?? "") || 0;

const listOrders: Record<string, (left: { object: RawObject; columns: Columns }, right: typeof left) => number> = {
  name: (left, right) =>
    String(left.object.metadata?.name ?? "").localeCompare(String(right.object.metadata?.name ?? "")) ||
    String(left.object.metadata?.namespace ?? "").localeCompare(String(right.object.metadata?.namespace ?? "")),
  restarts: (left, right) => Number(right.columns.restarts ?? 0) - Number(left.columns.restarts ?? 0),
  newest: (left, right) => createdAt(right.object) - createdAt(left.object),
  oldest: (left, right) => createdAt(left.object) - createdAt(right.object),
  status: (left, right) => String(left.columns.status ?? "").localeCompare(String(right.columns.status ?? "")),
};

/** The tools whose results carry text that someone with access to the cluster wrote. */
const clusterTextTools = new Set([
  "list_resource_kinds",
  "list_resources",
  "get_resource",
  "get_events",
  "get_pod_logs",
  "recent_changes",
  "gateway_route_for",
  "network_reachability",
  "control_plane_health",
  "gpu_health",
  "load_balancer_health",
  "list_check_findings",
  "test_check",
  "propose_check",
  "survey_cluster",
]);

// Custom resources name their columns after condition types, which whoever runs the cluster chooses.
const plainColumn = /^[A-Za-z0-9._/-]{1,63}$/;

const patchTypes = new Set(["merge", "strategic", "json"]);

const scalableKinds: Record<string, string> = {
  deployment: "Deployment",
  statefulset: "StatefulSet",
  replicaset: "ReplicaSet",
};
const restartableKinds: Record<string, string> = {
  deployment: "Deployment",
  statefulset: "StatefulSet",
  daemonset: "DaemonSet",
};

/** Runs the chat's tools against the cluster and the Freelens window of the cluster frame. */
export class AiToolExecutor {
  constructor(private readonly dependencies: AiToolExecutorDependencies) {}

  async execute(name: string, rawArgs: unknown, context: AiToolCallContext): Promise<AiToolResult> {
    const tool = findAiTool(name);

    if (!tool) {
      return { ok: false, text: `There is no tool ${name}.` };
    }

    // Checked here as well as where the tools are offered: the user can untick the box mid-turn.
    if (tool.access === "change" && !context.allowChanges()) {
      return { ok: false, text: 'Changes are not allowed in this chat: the user has to tick "Allow changes".' };
    }

    const args: Args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Args) : {};

    try {
      const text = await this.run(name, args, { ...context, via: { ...context.via, tool: name } });

      // A log's newest lines are the ones that matter, so a long log loses its beginning.
      const cut = name === "get_pod_logs" ? truncateKeepingEnd(text) : truncate(text);

      return { ok: true, text: clusterTextTools.has(name) ? this.asClusterData(cut, name) : cut };
    } catch (error) {
      // An API error quotes the cluster: an admission webhook's message is written by whoever runs it.
      return {
        ok: false,
        text:
          error instanceof ToolError || error instanceof PathSegmentError
            ? error.message
            : this.asClusterData(describeApiError(error), `${name} error`),
      };
    }
  }

  private asClusterData(text: string, source: string) {
    return wrapClusterData(text, source, this.dependencies.nonce?.());
  }

  private resource(args: Args): KubeApiResource {
    const kind = str(args, "kind", true);
    const group = str(args, "apiGroup");
    const resource = resolveResource(this.dependencies.knownResources(), kind, group);

    if (!resource) {
      throw new ToolError(
        `The cluster does not serve the kind ${kind}${group ? ` in the group ${group}` : ""}. Use list_resource_kinds.`,
      );
    }

    return resource;
  }

  private objectRef(args: Args) {
    const resource = this.resource(args);
    const name = str(args, "name", true);
    const namespace = str(args, "namespace");

    if (resource.namespaced && !namespace) {
      throw new ToolError(`${resource.kind} is namespaced: "namespace" is required.`);
    }

    pathSegment(name);

    if (resource.namespaced && namespace) pathSegment(namespace, "namespace");

    return {
      resource,
      name,
      namespace,
      path: objectPath(resource, name, namespace),
      label: `${resource.kind} ${namespace ? `${namespace}/` : ""}${name}`,
    };
  }

  private async change(context: AiToolCallContext, args: Args, request: Omit<ChangeRequest, "via">) {
    const changes = this.dependencies.changes;

    if (!changes) {
      throw new ToolError("Changes are not available in this window.");
    }

    const result = await changes(
      { ...request, via: context.via },
      { overrideLock: args.overrideLock === true, approve: context.approve },
    );

    if (!result.ok) {
      throw new ToolError(result.text);
    }

    return result.text;
  }

  private targetOf(ref: ReturnType<AiToolExecutor["objectRef"]>): ChangeTarget {
    return {
      apiVersion: apiVersionOf(ref.resource),
      kind: ref.resource.kind,
      ...(ref.namespace ? { namespace: ref.namespace } : {}),
      name: ref.name,
    };
  }

  private async run(name: string, args: Args, context: AiToolCallContext): Promise<string> {
    const { kube, now } = this.dependencies;

    switch (name) {
      case "list_check_findings":
      case "get_check_guide":
      case "test_check":
      case "propose_check": {
        const checks = this.dependencies.checks;

        if (!checks) {
          throw new ToolError("The checks are not available in this window.");
        }

        if (name === "list_check_findings") {
          return checks.findings({
            severity: str(args, "severity"),
            namespace: str(args, "namespace"),
            check: str(args, "check"),
          });
        }

        if (name === "get_check_guide") {
          return checks.guide();
        }

        const yaml = str(args, "yaml", true);

        return name === "test_check" ? checks.test(yaml) : checks.propose(yaml);
      }
      case "survey_cluster": {
        if (!this.dependencies.survey) {
          throw new ToolError("The survey is not available in this window.");
        }

        return this.dependencies.survey();
      }
      case "network_reachability": {
        const reachability = this.dependencies.reachability;

        if (!reachability) {
          throw new ToolError("The reachability view is not available in this window.");
        }

        const port = args.port;

        if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) {
          throw new ToolError('"port" must be a port number from 1 to 65535.');
        }

        return reachability.check({
          from: str(args, "from", true),
          to: str(args, "to", true),
          ...(port !== undefined ? { port } : {}),
          ...(str(args, "protocol") ? { protocol: str(args, "protocol") } : {}),
        });
      }
      case "gateway_route_for": {
        const trafficMap = this.dependencies.trafficMap;

        if (!trafficMap) {
          throw new ToolError("The traffic map is not available in this window.");
        }

        const headers = args.headers;

        if (headers !== undefined && (typeof headers !== "object" || headers === null || Array.isArray(headers))) {
          throw new ToolError('"headers" must be an object of header names and values.');
        }

        return trafficMap.routeFor({
          host: str(args, "host", true),
          path: str(args, "path"),
          method: str(args, "method"),
          headers: Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name, String(value)])),
        });
      }
      case "recent_changes": {
        const timeline = this.dependencies.timeline;
        const namespace = str(args, "namespace");
        const objectName = str(args, "name");
        const windowMinutes = num(args, "windowMinutes", 60, 7 * 24 * 60);

        if (!timeline) {
          throw new ToolError("The timeline is not available in this window.");
        }

        if (!objectName) {
          if (!namespace) throw new ToolError('"namespace" is required for the changes of a whole namespace.');

          return timeline.recentChanges({ kind: "Namespace", name: namespace }, windowMinutes);
        }

        const requestedKind = str(args, "kind", true);
        const resource = resolveResource(this.dependencies.knownResources(), requestedKind);
        const kind = resource?.kind ?? requestedKind;

        if (kind === "Namespace") {
          return timeline.recentChanges({ kind, name: objectName }, windowMinutes);
        }

        if (resource?.namespaced !== false && !namespace) {
          throw new ToolError(`${kind} is namespaced: "namespace" is required.`);
        }

        return timeline.recentChanges({ kind, namespace, name: objectName }, windowMinutes);
      }

      case "control_plane_health": {
        const controlPlane = this.dependencies.controlPlane;

        if (!controlPlane) {
          throw new ToolError("The control plane's health is not available in this window.");
        }

        return controlPlane.health(str(args, "window") ?? "1h", str(args, "component"));
      }

      case "gpu_health": {
        const gpus = this.dependencies.gpus;

        if (!gpus) {
          throw new ToolError("The GPUs are not available in this window.");
        }

        const scope = { node: str(args, "node"), namespace: str(args, "namespace"), pod: str(args, "pod") };

        if (scope.pod && !scope.namespace) {
          throw new ToolError("A pod needs its namespace.");
        }

        return gpus.health(scope);
      }

      case "load_balancer_health": {
        const loadBalancers = this.dependencies.loadBalancers;

        if (!loadBalancers) {
          throw new ToolError("Load-balancer health is not available in this window.");
        }

        const kind = str(args, "kind", true);

        if (kind !== "Service" && kind !== "Ingress" && kind !== "Gateway") {
          throw new ToolError('"kind" must be "Service", "Ingress" or "Gateway".');
        }

        return loadBalancers.health(kind, str(args, "namespace", true), str(args, "name", true));
      }

      case "get_current_view": {
        const { pathname, search } = this.dependencies.currentLocation();
        const params = new URLSearchParams(search);

        return dump({
          path: pathname,
          range:
            pathname === namedViewPaths["control-plane"] || pathname.startsWith(`${namedViewPaths["control-plane"]}/`)
              ? this.dependencies.controlPlane?.range()
              : undefined,
          namespaces: this.dependencies.namespaces.allSelected() ? "all" : this.dependencies.namespaces.selected(),
          quickSearch: this.dependencies.quickSearch.get() || undefined,
          detailsOpenFor: params.get("kube-details") || undefined,
        });
      }

      case "list_resource_kinds": {
        const query = (str(args, "query") ?? "").toLowerCase();
        const kinds = this.dependencies
          .knownResources()
          .filter((resource) => !resource.apiName.includes("/"))
          .filter(
            (resource) => !query || resource.kind.toLowerCase().includes(query) || resource.group.includes(query),
          );
        const unique = new Map(
          kinds.map((resource) => [
            `${resource.group}/${resource.kind}`,
            resolveResource(kinds, resource.kind, resource.group),
          ]),
        );

        return [...unique.values()]
          .filter((resource): resource is KubeApiResource => resource !== undefined)
          .map(
            (resource) =>
              `${resource.kind}\t${apiVersionOf(resource)}\t${resource.namespaced ? "namespaced" : "cluster"}`,
          )
          .sort()
          .join("\n");
      }

      case "list_resources": {
        const resource = this.resource(args);
        const namespace = str(args, "namespace");
        const nameContains = str(args, "nameContains")?.toLowerCase();
        const limit = num(args, "limit", 100, 500);
        const query: Record<string, string> = {};
        const labelSelector = str(args, "labelSelector");
        const fieldSelector = str(args, "fieldSelector");

        if (labelSelector) query.labelSelector = labelSelector;
        if (fieldSelector) query.fieldSelector = fieldSelector;

        const list = (await kube.get(collectionPath(resource, namespace), query)) as RawObject;

        // The rows show no values, but nothing past this point may be able to.
        for (const item of list?.items ?? []) {
          redactObjectInPlace(item, resource.kind);
        }

        const items: RawObject[] = (list?.items ?? []).filter(
          (item: RawObject) =>
            !nameContains ||
            String(item.metadata?.name ?? "")
              .toLowerCase()
              .includes(nameContains),
        );
        // Filters and the order apply to every object, before the rows are cut to the limit: a
        // question about the pods that restarted must not see only the first rows of a namespace.
        const minRestarts =
          typeof args.minRestarts === "number" && Number.isFinite(args.minRestarts) ? args.minRestarts : undefined;
        const statusIn = valueSet(str(args, "status"));
        const statusOut = valueSet(str(args, "statusNot"));
        const notReady = args.notReady === true;
        const sortBy = str(args, "sortBy");
        const order = sortBy === undefined ? undefined : listOrders[sortBy];

        if (sortBy !== undefined && !order) {
          throw new ToolError(`"sortBy" must be one of ${Object.keys(listOrders).join(", ")}.`);
        }

        const allRows = items.map((object) => ({ object, columns: statusColumns(resource.kind, object) }));

        // A filter on a column the kind lacks would match nothing: say which columns there are. The
        // columns of a custom resource depend on its objects (conditions), so every object counts, and
        // an empty list answers with no match rather than an error.
        if (allRows.length > 0) {
          const available = new Set([
            ...Object.keys(statusColumns(resource.kind, {})),
            ...allRows.flatMap(({ columns }) => Object.keys(columns)),
          ]);
          const needed: [boolean, string, string[]][] = [
            [minRestarts !== undefined, "minRestarts", ["restarts"]],
            [Boolean(statusIn), "status", ["status", "conditions"]],
            [Boolean(statusOut), "statusNot", ["status", "conditions"]],
            [notReady, "notReady", ["ready", "status"]],
          ];

          for (const [used, filter, columns] of needed) {
            if (used && !columns.some((column) => available.has(column))) {
              throw new ToolError(
                `"${filter}" filters the ${columns.join(" or ")} column, which ${resource.kind} does not have. Its columns: ${
                  [...available].filter((column) => plainColumn.test(column)).join(", ") ||
                  "none besides name, namespace and age"
                }.`,
              );
            }
          }
        }

        const filtered = minRestarts !== undefined || statusIn || statusOut || notReady;
        const rows = allRows.filter(
          ({ columns }) =>
            (minRestarts === undefined || Number(columns.restarts ?? 0) >= minRestarts) &&
            (!statusIn || statusIsOneOf(columns, statusIn)) &&
            (!statusOut || !statusIsOneOf(columns, statusOut)) &&
            (!notReady || isNotReady(columns)),
        );

        if (order) {
          rows.sort(order);
        }

        const shown = rows.slice(0, limit).map(({ object }) => object);
        const table = formatObjectTable(resource.kind, shown, now());

        return `${items.length} ${resource.kind}${items.length === 1 ? "" : "s"}${namespace ? ` in ${namespace}` : ""}${
          filtered ? `, ${rows.length} matching` : ""
        }${order ? `, by ${sortBy}` : ""}${rows.length > shown.length ? `, the first ${shown.length} shown` : ""}${
          table ? `\n${table}` : ""
        }`;
      }

      case "get_resource": {
        const { path, resource } = this.objectRef(args);
        const object = (await kube.get(path)) as RawObject;

        if (object?.kind && (object.kind !== resource.kind || object.kind.endsWith("List"))) {
          throw new ToolError(`The cluster answered with ${object.kind}, not a ${resource.kind}; nothing is shown.`);
        }

        return dump(sanitizeObject(object, resource.kind), {
          lineWidth: 160,
          noRefs: true,
        });
      }

      case "get_events": {
        const namespace = str(args, "namespace");
        const requestedKind = str(args, "kind");
        // The field selector compares the kind exactly: "deployment" must become "Deployment".
        const kind = requestedKind
          ? (resolveResource(this.dependencies.knownResources(), requestedKind)?.kind ?? requestedKind)
          : undefined;
        const objectName = str(args, "name");
        const selectors = [
          ...(kind ? [`involvedObject.kind=${kind}`] : []),
          ...(objectName ? [`involvedObject.name=${objectName}`] : []),
          ...(args.warningsOnly === true ? ["type=Warning"] : []),
        ];
        const list = (await kube.get(
          namespace ? `/api/v1/namespaces/${pathSegment(namespace, "namespace")}/events` : "/api/v1/events",
          selectors.length ? { fieldSelector: selectors.join(",") } : undefined,
        )) as RawObject;
        const time = (event: RawObject) =>
          Date.parse(event.lastTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp ?? "") || 0;
        const events: RawObject[] = [...(list?.items ?? [])].sort((left, right) => time(right) - time(left));
        const shown = events.slice(0, num(args, "limit", 50, 500));

        return [
          `${events.length} events${events.length > shown.length ? `, the newest ${shown.length} shown` : ""}`,
          ...shown.map((event) =>
            [
              formatAge(time(event), now()),
              event.type,
              event.reason,
              `${event.involvedObject?.kind}/${event.involvedObject?.namespace ? `${event.involvedObject.namespace}/` : ""}${event.involvedObject?.name}`,
              (event.count ?? 1) > 1 ? `(x${event.count})` : "",
              String(event.message ?? "").trim(),
            ]
              .filter(Boolean)
              .join("  "),
          ),
        ].join("\n");
      }

      case "get_pod_logs": {
        const podName = str(args, "name", true);
        const namespace = str(args, "namespace", true);
        const container = str(args, "container");
        const log = await kube.get(
          `/api/v1/namespaces/${pathSegment(namespace, "namespace")}/pods/${pathSegment(podName, "pod name")}/log`,
          {
            tailLines: num(args, "tailLines", 100, 1000),
            ...(container ? { container } : {}),
            ...(args.previous === true ? { previous: true } : {}),
          },
        );

        return typeof log === "string" ? log || "(the log is empty)" : JSON.stringify(log);
      }

      case "open_view": {
        const view = str(args, "view");
        const path = view ? namedViewPaths[view] : viewPathOf(this.resource(args));

        if (!path) {
          throw new ToolError(view ? `There is no view ${view}.` : "Freelens has no list view for this kind.");
        }

        this.dependencies.navigate(path);

        return `Opened ${path}`;
      }

      case "show_details": {
        const { path, label } = this.objectRef(args);

        this.dependencies.showDetails(path);

        return `Showing the details of ${label}`;
      }

      case "select_namespaces": {
        const namespaces = Array.isArray(args.namespaces)
          ? args.namespaces.filter((namespace): namespace is string => typeof namespace === "string")
          : [];

        this.dependencies.namespaces.select(namespaces);

        return namespaces.length ? `Selected the namespaces ${namespaces.join(", ")}` : "Selected all namespaces";
      }

      case "set_search": {
        const text = typeof args.text === "string" ? args.text : "";

        this.dependencies.quickSearch.set(text);

        return text ? `Searching for "${text}"` : "Cleared the search";
      }

      case "set_advanced_search": {
        const resource = this.resource(args);
        const path = viewPathOf(resource);
        const conditions = (Array.isArray(args.conditions) ? args.conditions : []).map((condition, index) =>
          this.toCondition(condition, index),
        );

        if (!path) {
          throw new ToolError("Freelens has no list view for this kind.");
        }

        this.dependencies.advancedSearch.set(`${apiVersionOf(resource)}/${resource.kind}`, conditions);
        this.dependencies.navigate(path);

        return `Set ${conditions.length} advanced search condition${conditions.length === 1 ? "" : "s"} on ${path}`;
      }

      case "scale_workload": {
        const kind = scalableKinds[String(args.kind).toLowerCase()];
        const replicas = args.replicas;

        if (!kind) throw new ToolError("Only a Deployment, StatefulSet or ReplicaSet can be scaled.");
        if (typeof replicas !== "number" || !Number.isInteger(replicas) || replicas < 0) {
          throw new ToolError('"replicas" must be a whole number of at least 0.');
        }

        const ref = this.objectRef({ ...args, kind, apiGroup: "apps" });

        return this.change(context, args, {
          action: "scale",
          target: this.targetOf(ref),
          objectPath: ref.path,
          summary: `Scale ${ref.label} to ${replicas} replica${replicas === 1 ? "" : "s"}`,
          writes: [{ method: "PATCH", path: `${ref.path}/scale`, patchType: "merge", body: { spec: { replicas } } }],
        });
      }

      case "restart_workload": {
        const kind = restartableKinds[String(args.kind).toLowerCase()];

        if (!kind) throw new ToolError("Only a Deployment, StatefulSet or DaemonSet can be restarted.");

        const ref = this.objectRef({ ...args, kind, apiGroup: "apps" });

        // What `kubectl rollout restart` does.
        return this.change(context, args, {
          action: "restart",
          target: this.targetOf(ref),
          objectPath: ref.path,
          summary: `Restart ${ref.label}`,
          writes: [
            {
              method: "PATCH",
              path: ref.path,
              patchType: "merge",
              body: {
                spec: {
                  template: {
                    metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date(now()).toISOString() } },
                  },
                },
              },
            },
          ],
        });
      }

      case "delete_resource": {
        const ref = this.objectRef(args);

        return this.change(context, args, {
          action: "delete",
          target: this.targetOf(ref),
          objectPath: ref.path,
          summary: `Delete ${ref.label}`,
          writes: [{ method: "DELETE", path: ref.path, options: { propagationPolicy: "Background" } }],
        });
      }

      case "patch_resource": {
        const ref = this.objectRef(args);
        const patchType = str(args, "patchType", true);

        if (!patchTypes.has(patchType)) throw new ToolError('"patchType" must be merge, strategic or json.');
        if (patchType === "json" ? !Array.isArray(args.patch) : typeof args.patch !== "object" || args.patch === null) {
          throw new ToolError(
            patchType === "json" ? "A JSON Patch is an array of operations." : "The patch must be an object.",
          );
        }

        return this.change(context, args, {
          action: "patch",
          target: this.targetOf(ref),
          objectPath: ref.path,
          // The summary is recorded in the log and the cluster: a Secret's values must not reach it.
          summary:
            ref.resource.kind === "Secret"
              ? `Patch ${ref.label}`
              : `Patch ${ref.label} with ${truncate(JSON.stringify(args.patch), 300)}`,
          writes: [{ method: "PATCH", path: ref.path, patchType: patchType as PatchType, body: args.patch }],
        });
      }

      case "set_node_schedulable": {
        const nodeName = str(args, "name", true);
        const schedulable = args.schedulable === true;

        const path = `/api/v1/nodes/${pathSegment(nodeName, "node name")}`;

        return this.change(context, args, {
          action: schedulable ? "uncordon" : "cordon",
          target: { apiVersion: "v1", kind: "Node", name: nodeName },
          objectPath: path,
          summary: `${schedulable ? "Uncordon" : "Cordon"} node ${nodeName}`,
          writes: [{ method: "PATCH", path, patchType: "merge", body: { spec: { unschedulable: !schedulable } } }],
        });
      }

      default:
        throw new ToolError(`There is no tool ${name}.`);
    }
  }

  private toCondition(raw: unknown, index: number): SearchCondition {
    const condition = raw && typeof raw === "object" ? (raw as Args) : {};
    const field = str(condition, "field", true) as string;
    const operator = str(condition, "operator", true) as string;
    const value = typeof condition.value === "string" ? condition.value : String(condition.value ?? "");
    const negate = condition.negate === true;

    if (quantityFieldIds.has(field) && quantitySearchOperators.some(({ id }) => id === operator)) {
      return { id: createConditionId(), kind: "quantity", field, operator: operator as never, value, negate };
    }

    if (textSearchOperators.some(({ id }) => id === operator)) {
      return {
        id: createConditionId(),
        kind: "text",
        field: field === "any" ? anyFieldId : field,
        operator: operator as never,
        value,
        negate,
      };
    }

    if (timeSearchOperators.some(({ id }) => id === operator)) {
      return { id: createConditionId(), kind: "time", field, operator: operator as never, value, negate };
    }

    throw new ToolError(`Condition ${index + 1}: unknown operator "${operator}".`);
  }
}
