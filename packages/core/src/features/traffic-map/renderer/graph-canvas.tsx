/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./traffic-map.module.scss";

import type { GraphStatus } from "../common/conditions";
import type { LayoutResult, Point } from "./layout";

export const nodeWidth = 220;
export const nodeHeight = 54;

const trafficMapLaneTitles: Record<string, string> = { gateway: "Gateway API", ingress: "Ingress" };
const laneGap = 56;
const laneTitleHeight = 28;
const minZoom = 0.1;
const maxZoom = 2.5;
const readableZoom = 0.7;

const kindLabels: Partial<Record<string, string>> = {
  GatewayClass: "GatewayClass",
  IngressClass: "IngressClass",
  IngressRule: "Rule",
  More: "Endpoints",
};

export type Selection = { readonly type: "node" | "edge"; readonly id: string } | undefined;

/** What the canvas draws of a node; the traffic map's nodes and other graphs' have it. */
export interface CanvasNode {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly detail?: string;
  readonly status: GraphStatus;
  /** A small marker at the node's top right, such as the health of its load balancer. */
  readonly badge?: { readonly text: string; readonly status: GraphStatus };
}

export interface CanvasEdge {
  readonly id: string;
  readonly status: GraphStatus;
  readonly refused?: boolean;
  readonly label?: string;
}

interface GraphCanvasProps<Node extends CanvasNode> {
  readonly nodes: readonly Node[];
  readonly edges: readonly CanvasEdge[];
  readonly layout: LayoutResult;
  /** Changes when the user shows another part of the map, which places the view again. */
  readonly viewKey: string;
  readonly highlighted: ReadonlySet<string>;
  readonly selection: Selection;
  readonly onSelect: (selection: Selection) => void;
  readonly onOpen: (node: Node) => void;
  /** The title of each lane, by its name. */
  readonly laneTitles?: Readonly<Record<string, string>>;
  /** Prefixes the test ids and the ids of the arrow markers. */
  readonly idPrefix?: string;
}

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

const pathOf = (points: readonly Point[]) => {
  if (points.length === 0) return "";

  const [first, ...rest] = points;

  if (rest.length < 2) return `M${first.x},${first.y}${rest.map(({ x, y }) => ` L${x},${y}`).join("")}`;

  // A smooth curve through dagre's points: each segment ends at the middle of the next.
  let d = `M${first.x},${first.y}`;

  for (let index = 0; index < rest.length - 1; index += 1) {
    const control = rest[index];
    const next = rest[index + 1];
    const end = index === rest.length - 2 ? next : { x: (control.x + next.x) / 2, y: (control.y + next.y) / 2 };

    d += ` Q${control.x},${control.y} ${end.x},${end.y}`;
  }

  return d;
};

/** A layered graph, as the traffic map draws it: lanes laid out left to right, panned by dragging, zoomed with the wheel. */
export const GraphCanvas = <Node extends CanvasNode>({
  nodes,
  edges,
  layout,
  viewKey,
  highlighted,
  selection,
  onSelect,
  onOpen,
  laneTitles = trafficMapLaneTitles,
  idPrefix = "traffic-map",
}: GraphCanvasProps<Node>) => {
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const drag = useRef<{ x: number; y: number; viewX: number; viewY: number; moved: boolean }>(undefined);
  // Whether the pointer moved since it went down: then the click that ends a drag selects nothing.
  const dragged = useRef(false);

  const lanes = useMemo(() => {
    let top = 0;

    return layout.lanes.map((lane) => {
      const placed = { ...lane, top: top + laneTitleHeight };

      top += laneTitleHeight + lane.height + laneGap;

      return placed;
    });
  }, [layout]);

  const size = useMemo(
    () => ({
      width: Math.max(0, ...lanes.map((lane) => lane.width)),
      height: lanes.reduce((height, lane) => Math.max(height, lane.top + lane.height), 0),
    }),
    [lanes],
  );

  const placeOf = useMemo(() => {
    const places = new Map<string, Point>();

    for (const lane of lanes) {
      for (const [id, { x, y }] of Object.entries(lane.nodes)) places.set(id, { x, y: y + lane.top });
    }

    return places;
  }, [lanes]);

  const edgePoints = useMemo(() => {
    const points = new Map<string, Point[]>();

    for (const lane of lanes) {
      for (const [id, path] of Object.entries(lane.edges))
        points.set(
          id,
          path.map(({ x, y }) => ({ x, y: y + lane.top })),
        );
    }

    return points;
  }, [lanes]);

  // The whole map in the window, or, for a map too large to read that way, its top at a size that
  // still reads, to scroll through.
  const place = (whole: boolean) => {
    const box = svg.current?.getBoundingClientRect();

    if (!box || !size.width || !size.height) return;

    const fitted = Math.min(
      1,
      Math.max(minZoom, Math.min(box.width / (size.width + 32), box.height / (size.height + 32))),
    );
    const k = whole ? fitted : Math.max(fitted, Math.min(readableZoom, box.width / (size.width + 32)));

    setView({ k, x: Math.max(16, (box.width - size.width * k) / 2), y: 16 });
  };

  useEffect(() => place(false), [viewKey]);

  // The wheel scrolls the map and, with Ctrl (or a pinch, which arrives as one), zooms it. Not
  // passive, so that it does not also scroll the page.
  useEffect(() => {
    const element = svg.current;

    if (!element) return undefined;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();

      if (!event.ctrlKey && !event.metaKey) {
        setView((current) => ({
          ...current,
          x: current.x - (event.shiftKey ? event.deltaY : event.deltaX),
          y: current.y - (event.shiftKey ? 0 : event.deltaY),
        }));

        return;
      }

      const box = element.getBoundingClientRect();
      const pointer = { x: event.clientX - box.left, y: event.clientY - box.top };

      setView((current) => {
        const k = Math.min(maxZoom, Math.max(minZoom, current.k * Math.exp(-event.deltaY / 500)));

        return {
          k,
          x: pointer.x - ((pointer.x - current.x) * k) / current.k,
          y: pointer.y - ((pointer.y - current.y) * k) / current.k,
        };
      });
    };

    element.addEventListener("wheel", onWheel, { passive: false });

    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const showLabels = edges.length <= 80;
  const selectedNode = selection?.type === "node" ? selection.id : undefined;
  const selectedEdge = selection?.type === "edge" ? selection.id : undefined;
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  return (
    <div className={styles.canvas}>
      <svg
        ref={svg}
        className={styles.svg}
        data-testid={`${idPrefix}-graph`}
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, y: event.clientY, viewX: view.x, viewY: view.y, moved: false };
          dragged.current = false;
        }}
        onPointerMove={(event) => {
          const current = drag.current;

          if (!current || event.buttons !== 1) return;

          const dx = event.clientX - current.x;
          const dy = event.clientY - current.y;

          if (Math.abs(dx) + Math.abs(dy) > 3) {
            current.moved = true;
            dragged.current = true;
          }

          if (current.moved) setView((previous) => ({ ...previous, x: current.viewX + dx, y: current.viewY + dy }));
        }}
        onPointerUp={(event) => {
          if (drag.current && !drag.current.moved && event.target === svg.current) onSelect(undefined);
          drag.current = undefined;
        }}
      >
        <defs>
          {(["ok", "warning", "error", "unknown", "highlight"] as const).map((status) => (
            <marker
              key={status}
              id={`${idPrefix}-arrow-${status}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" className={cssNames(styles.arrow, styles[status])} />
            </marker>
          ))}
        </defs>
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {lanes.map((lane) => (
            <text key={lane.lane} x={0} y={lane.top - 10} className={styles.laneTitle}>
              {laneTitles[lane.lane] ?? lane.lane}
            </text>
          ))}
          {edges.map((edge) => {
            const points = edgePoints.get(edge.id);

            if (!points) return null;

            const lit = highlighted.has(edge.id);
            const middle = points[Math.floor(points.length / 2)];
            const marker = lit ? "highlight" : edge.status;

            return (
              <g
                key={edge.id}
                className={cssNames(styles.edge, styles[edge.status], {
                  [styles.refused]: edge.refused,
                  [styles.lit]: lit,
                  [styles.selected]: edge.id === selectedEdge,
                })}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!dragged.current) onSelect({ type: "edge", id: edge.id });
                }}
              >
                <path d={pathOf(points)} className={styles.edgeHit} />
                <path d={pathOf(points)} className={styles.edgeLine} markerEnd={`url(#${idPrefix}-arrow-${marker})`} />
                {edge.label && (showLabels || lit) && middle && (
                  <text x={middle.x} y={middle.y - 4} className={styles.edgeLabel} textAnchor="middle">
                    {cut(edge.label, 32)}
                  </text>
                )}
              </g>
            );
          })}
          {[...placeOf].map(([id, { x, y }]) => {
            const node = nodeById.get(id);

            if (!node) return null;

            const kind = kindLabels[node.kind] ?? node.kind;

            return (
              <g
                key={id}
                transform={`translate(${x - nodeWidth / 2},${y - nodeHeight / 2})`}
                className={cssNames(styles.node, styles[node.status], {
                  [styles.lit]: highlighted.has(id),
                  [styles.selected]: id === selectedNode,
                })}
                data-testid={`${idPrefix}-node-${id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!dragged.current) onSelect({ type: "node", id });
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  onOpen(node);
                }}
              >
                <title>
                  {[`${node.kind} ${node.namespace ? `${node.namespace}/` : ""}${node.name}`, node.detail]
                    .filter(Boolean)
                    .join("\n")}
                </title>
                <rect width={nodeWidth} height={nodeHeight} rx={6} className={styles.nodeBox} />
                <rect width={5} height={nodeHeight} rx={2} className={styles.nodeStatus} />
                <text x={14} y={16} className={styles.nodeKind}>
                  {cut(node.namespace ? `${kind} · ${node.namespace}` : kind, 34)}
                </text>
                <text x={14} y={33} className={styles.nodeName}>
                  {cut(node.name, 27)}
                </text>
                {node.detail && (
                  <text x={14} y={47} className={styles.nodeDetail}>
                    {cut(node.detail, 34)}
                  </text>
                )}
                {node.badge && (
                  <g
                    transform={`translate(${nodeWidth - 30},6)`}
                    className={cssNames(styles.badge, styles[node.badge.status])}
                    data-testid={`${idPrefix}-badge-${id}`}
                  >
                    <rect width={24} height={14} rx={7} className={styles.badgeBox} />
                    <text x={12} y={10.5} textAnchor="middle" className={styles.badgeText}>
                      {node.badge.text}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className={styles.zoom}>
        <button
          type="button"
          title="Zoom in"
          onClick={() => setView((current) => ({ ...current, k: Math.min(maxZoom, current.k * 1.25) }))}
        >
          +
        </button>
        <button
          type="button"
          title="Zoom out"
          onClick={() => setView((current) => ({ ...current, k: Math.max(minZoom, current.k / 1.25) }))}
        >
          −
        </button>
        <button type="button" title="Fit to the window" onClick={() => place(true)} data-testid={`${idPrefix}-fit`}>
          Fit
        </button>
      </div>
    </div>
  );
};
