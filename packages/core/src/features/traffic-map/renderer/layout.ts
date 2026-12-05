/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import dagre from "@dagrejs/dagre";

// The layered layout of the traffic map, run in a Web Worker: a few hundred nodes take dagre long
// enough to stall the window.

export interface LayoutLaneRequest {
  readonly lane: string;
  readonly nodes: readonly { readonly id: string; readonly width: number; readonly height: number }[];
  readonly edges: readonly { readonly id: string; readonly from: string; readonly to: string }[];
}

export interface LayoutRequest {
  readonly id: number;
  readonly lanes: readonly LayoutLaneRequest[];
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface LaneLayout {
  readonly lane: string;
  readonly width: number;
  readonly height: number;
  /** The center of each node. */
  readonly nodes: Readonly<Record<string, Point>>;
  readonly edges: Readonly<Record<string, readonly Point[]>>;
}

export interface LayoutResult {
  readonly id: number;
  readonly lanes: readonly LaneLayout[];
}

const largeLane = 60;

const layoutLane = ({ lane, nodes, edges }: LayoutLaneRequest): LaneLayout => {
  const graph = new dagre.graphlib.Graph();

  // A large lane is aligned to the top: centered, a Gateway with hundreds of routes would sit
  // thousands of pixels down, out of view, where its routes start.
  graph.setGraph({
    rankdir: "LR",
    nodesep: 14,
    ranksep: 90,
    edgesep: 10,
    marginx: 16,
    marginy: 16,
    ...(nodes.length > largeLane ? { align: "UL" as const } : {}),
  });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });

  for (const edge of edges) {
    if (graph.hasNode(edge.from) && graph.hasNode(edge.to)) graph.setEdge(edge.from, edge.to, { id: edge.id });
  }

  dagre.layout(graph);

  const label = graph.graph();

  return {
    lane,
    width: label.width ?? 0,
    height: label.height ?? 0,
    nodes: Object.fromEntries(
      graph.nodes().map((id) => {
        const { x, y } = graph.node(id);

        return [id, { x, y }];
      }),
    ),
    edges: Object.fromEntries(
      graph.edges().map((key) => {
        const edge = graph.edge(key) as { id: string; points?: Point[] };

        return [edge.id, (edge.points ?? []).map(({ x, y }) => ({ x, y }))];
      }),
    ),
  };
};

export const layoutLanes = (request: LayoutRequest): LayoutResult => ({
  id: request.id,
  lanes: request.lanes.filter((lane) => lane.nodes.length > 0).map(layoutLane),
});
