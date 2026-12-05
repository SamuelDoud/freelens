/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { statusOrder } from "./conditions";
import { nodeRank } from "./graph-model";

import type { GraphEdge, GraphNode, Lane, TrafficGraph } from "./graph-model";

export const defaultMaxNodes = 300;
export const defaultMaxEdges = 600;

export interface GraphFilter {
  /** Only what these namespaces' routes, Ingresses, Services and Gateways take part in. */
  readonly namespaces?: ReadonlySet<string>;
  /** Only this Gateway, by its node id, and what it serves. Leaves out the Ingress lane. */
  readonly gateway?: string;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
}

export interface LimitedGraph extends TrafficGraph {
  /** The nodes and edges after the filters, before the caps. */
  readonly total: { readonly nodes: number; readonly edges: number };
}

const walk = (seeds: Iterable<string>, next: ReadonlyMap<string, readonly string[]>) => {
  const seen = new Set(seeds);
  const queue = [...seen];

  while (queue.length) {
    for (const id of next.get(queue.pop() as string) ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }

  return seen;
};

const adjacency = (edges: readonly GraphEdge[]) => {
  const down = new Map<string, string[]>();
  const up = new Map<string, string[]>();

  for (const { from, to } of edges) {
    down.set(from, [...(down.get(from) ?? []), to]);
    up.set(to, [...(up.get(to) ?? []), from]);
  }

  return { down, up };
};

/** The part of the map the filters keep, before the caps. */
export const filterGraph = (graph: TrafficGraph, filter: GraphFilter): TrafficGraph => {
  if (!filter.gateway && !filter.namespaces?.size) return graph;

  const { down, up } = adjacency(graph.edges);
  let keep: Set<string>;

  if (filter.gateway) {
    keep = walk([filter.gateway], down);

    for (const id of up.get(filter.gateway) ?? []) keep.add(id);
  } else {
    const seeds = graph.nodes
      .filter(
        (node) => node.namespace !== undefined && filter.namespaces?.has(node.namespace) && node.kind !== "Listener",
      )
      .map((node) => node.id);

    keep = new Set([...walk(seeds, down), ...walk(seeds, up)]);
  }

  return {
    nodes: graph.nodes.filter((node) => keep.has(node.id)),
    edges: graph.edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to)),
  };
};

const byConcern = (left: GraphNode, right: GraphNode) =>
  statusOrder(right.status) - statusOrder(left.status) ||
  (left.namespace ?? "").localeCompare(right.namespace ?? "") ||
  left.name.localeCompare(right.name);

// A lane is kept in units: its top ranks whole (classes, Gateways, listeners), then each route or
// Ingress with what it sends to, troubled ones first, as long as they fit. A unit that does not
// fit is left out whole, so that nothing shows cut off from where its traffic comes from.
const unitsOf = (nodes: readonly GraphNode[], down: ReadonlyMap<string, readonly string[]>) => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const heads = nodes.filter((node) => nodeRank[node.kind] === (node.lane === "gateway" ? 3 : 1)).sort(byConcern);
  const base = nodes
    .filter((node) => nodeRank[node.kind] < (node.lane === "gateway" ? 3 : 1))
    .sort((left, right) => nodeRank[left.kind] - nodeRank[right.kind] || byConcern(left, right));
  const units = heads.map((head) => [...walk([head.id], down)].filter((id) => byId.has(id)));
  const inUnits = new Set(units.flat());
  const loose = nodes.filter(
    (node) => !inUnits.has(node.id) && nodeRank[node.kind] >= (node.lane === "gateway" ? 3 : 1),
  );

  return { base: base.map((node) => node.id), units: [...units, ...loose.map((node) => [node.id])] };
};

const fillLane = (
  nodes: readonly GraphNode[],
  down: ReadonlyMap<string, readonly string[]>,
  budget: number,
  keep: Set<string>,
) => {
  const { base, units } = unitsOf(nodes, down);
  let used = 0;

  for (const id of base) {
    if (used >= budget) return;
    keep.add(id);
    used += 1;
  }

  for (const unit of units) {
    const added = unit.filter((id) => !keep.has(id));

    if (used + added.length > budget) continue;

    for (const id of added) keep.add(id);
    used += added.length;
  }
};

/**
 * The part of the traffic map that is shown: the filters applied, then at most `maxNodes` nodes
 * and `maxEdges` edges, shared between the lanes by their size.
 */
export const limitGraph = (graph: TrafficGraph, filter: GraphFilter = {}): LimitedGraph => {
  const filtered = filterGraph(graph, filter);
  const lanes: Lane[] = filter.gateway ? ["gateway"] : ["gateway", "ingress"];
  const maxNodes = filter.maxNodes ?? defaultMaxNodes;
  const maxEdges = filter.maxEdges ?? defaultMaxEdges;
  const inLanes = filtered.nodes.filter((node) => lanes.includes(node.lane));
  const total = {
    nodes: inLanes.length,
    edges: filtered.edges.length,
  };

  if (inLanes.length <= maxNodes && filtered.edges.length <= maxEdges) {
    return { nodes: inLanes, edges: filtered.edges, total };
  }

  const { down } = adjacency(filtered.edges);
  const keep = new Set<string>();
  const ingress = inLanes.filter((node) => node.lane === "ingress");
  const gateway = inLanes.filter((node) => node.lane === "gateway");
  const ingressBudget = ingress.length
    ? Math.min(
        ingress.length,
        Math.max(Math.round((maxNodes * ingress.length) / inLanes.length), Math.min(ingress.length, 50)),
      )
    : 0;

  fillLane(gateway, down, maxNodes - ingressBudget, keep);
  fillLane(ingress, down, maxNodes - keep.size, keep);

  const edges = filtered.edges
    .filter((edge) => keep.has(edge.from) && keep.has(edge.to))
    .sort((left, right) => statusOrder(right.status) - statusOrder(left.status))
    .slice(0, maxEdges);

  return { nodes: inLanes.filter((node) => keep.has(node.id)), edges, total };
};
