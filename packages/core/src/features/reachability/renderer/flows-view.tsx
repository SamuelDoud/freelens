/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Spinner } from "@freelensapp/spinner";
import { useEffect, useMemo, useRef, useState } from "react";
import { GraphCanvas } from "../../traffic-map/renderer/graph-canvas";
import { requestLayout } from "../../traffic-map/renderer/layout-client";
import styles from "./reachability.module.scss";

import type { GraphStatus } from "../../traffic-map/common/conditions";
import type { CanvasEdge, CanvasNode, Selection } from "../../traffic-map/renderer/graph-canvas";
import type { LayoutResult } from "../../traffic-map/renderer/layout";
import type { FlowGraph } from "../common/flows";

const nodeWidth = 220;
const nodeHeight = 54;

interface FlowNode extends CanvasNode {
  readonly pods: number;
  readonly sample?: string;
  readonly isolatedBy: { readonly ingress: readonly string[]; readonly egress: readonly string[] };
}

interface FlowLink extends CanvasEdge {
  readonly from: string;
  readonly to: string;
  readonly ports: readonly string[];
  readonly count: number;
}

interface FlowsViewProps {
  readonly graph: FlowGraph;
  readonly byNamespace: boolean;
  readonly onCheck: (from: string, to: string, port?: string) => void;
}

const isolationText = ({ ingress, egress }: FlowNode["isolatedBy"]) =>
  ingress.length && egress.length
    ? "restricted in and out"
    : ingress.length
      ? "restricted in"
      : egress.length
        ? "restricted out"
        : "open";

const statusOf = ({ ingress, egress }: FlowNode["isolatedBy"]): GraphStatus =>
  ingress.length || egress.length ? "ok" : "unknown";

/** The groups as nodes, or their namespaces when grouped so, and the allowed flows between them. */
const toCanvas = (graph: FlowGraph, byNamespace: boolean) => {
  if (!byNamespace) {
    const nodes: FlowNode[] = graph.groups.map((group) => ({
      id: group.id,
      kind: "Workload",
      name: group.workload,
      namespace: group.namespace,
      detail: `${group.pods} ${group.pods === 1 ? "pod" : "pods"} · ${isolationText(group.isolatedBy)}`,
      status: statusOf(group.isolatedBy),
      pods: group.pods,
      sample: `${group.namespace}/${group.sample}`,
      isolatedBy: group.isolatedBy,
    }));
    const edges: FlowLink[] = graph.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      status: edge.restricted ? "ok" : "unknown",
      label: edge.ports.join(", "),
      ports: edge.ports,
      count: 1,
    }));

    return { nodes, edges };
  }

  const groupsOf = new Map<string, FlowGraph["groups"][number][]>();

  for (const group of graph.groups) groupsOf.set(group.namespace, [...(groupsOf.get(group.namespace) ?? []), group]);

  const namespaceOf = new Map(graph.groups.map((group) => [group.id, group.namespace]));
  const nodes: FlowNode[] = [...groupsOf].map(([namespace, groups]) => {
    const isolatedBy = {
      ingress: [...new Set(groups.flatMap((group) => group.isolatedBy.ingress))],
      egress: [...new Set(groups.flatMap((group) => group.isolatedBy.egress))],
    };
    const pods = groups.reduce((sum, group) => sum + group.pods, 0);

    return {
      id: namespace,
      kind: "Namespace",
      name: namespace,
      detail: `${groups.length} workloads · ${pods} pods`,
      status: statusOf(isolatedBy),
      pods,
      isolatedBy,
    };
  });
  const links = new Map<string, FlowLink>();

  for (const edge of graph.edges) {
    const from = namespaceOf.get(edge.from) ?? "";
    const to = namespaceOf.get(edge.to) ?? "";
    const id = `${from}->${to}`;
    const known = links.get(id);
    const count = (known?.count ?? 0) + 1;

    links.set(id, {
      id,
      from,
      to,
      status: edge.restricted || known?.status === "ok" ? "ok" : "unknown",
      label: `${count} ${count === 1 ? "flow" : "flows"}`,
      ports: [...new Set([...(known?.ports ?? []), ...edge.ports])],
      count,
    });
  }

  return { nodes, edges: [...links.values()].filter(({ from, to }) => from !== to) };
};

/** The graph of allowed flows, laid out in the traffic map's layout worker. */
export const FlowsView = ({ graph, byNamespace, onCheck }: FlowsViewProps) => {
  const { nodes, edges } = useMemo(() => toCanvas(graph, byNamespace), [graph, byNamespace]);
  const [layout, setLayout] = useState<{ key: string; result: LayoutResult }>();
  const [error, setError] = useState<string>();
  const [selection, setSelection] = useState<Selection>();
  const latest = useRef("");
  const key = useMemo(
    () => `${byNamespace}\n${nodes.map(({ id }) => id).join("\n")}\n\n${edges.map(({ id }) => id).join("\n")}`,
    [nodes, edges, byNamespace],
  );

  useEffect(() => {
    latest.current = key;
    requestLayout([
      {
        lane: "flows",
        nodes: nodes.map(({ id }) => ({ id, width: nodeWidth, height: nodeHeight })),
        edges: edges.map(({ id, from, to }) => ({ id, from, to })),
      },
    ])
      .then((result) => {
        if (latest.current === key) {
          setLayout({ key, result });
          setError(undefined);
        }
      })
      .catch((failure: Error) => {
        if (latest.current === key) setError(failure.message);
      });
  }, [key]);

  const selectedNode = selection?.type === "node" ? nodes.find(({ id }) => id === selection.id) : undefined;
  // A selected node lights its flows, which a dense graph otherwise hides among the others.
  const highlighted = useMemo(
    () =>
      new Set(
        selectedNode
          ? edges
              .filter(({ from, to }) => from === selectedNode.id || to === selectedNode.id)
              .flatMap(({ id, from, to }) => [id, from, to])
          : [],
      ),
    [selectedNode, edges],
  );
  const selectedEdge = selection?.type === "edge" ? edges.find(({ id }) => id === selection.id) : undefined;
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  if (nodes.length === 0) return <div className={styles.empty}>No pods here.</div>;

  return (
    <div className={styles.flows}>
      <div className={styles.graph}>
        {error ? (
          <div className={styles.empty}>The layout failed: {error}</div>
        ) : layout?.key === key ? (
          <GraphCanvas
            nodes={nodes}
            edges={edges}
            layout={layout.result}
            viewKey={key}
            highlighted={highlighted}
            selection={selection}
            onSelect={setSelection}
            onOpen={(node) => setSelection({ type: "node", id: node.id })}
            laneTitles={{ flows: byNamespace ? "Namespaces" : "Workloads" }}
            idPrefix="reachability"
          />
        ) : (
          <Spinner center />
        )}
      </div>
      <aside className={styles.flowSide} data-testid="reachability-flow-side">
        {selectedNode ? (
          <div>
            <div className={styles.label}>{selectedNode.kind}</div>
            <h3 className={styles.sideName}>
              {selectedNode.namespace ? `${selectedNode.namespace}/` : ""}
              {selectedNode.name}
            </h3>
            <p className={styles.muted}>{selectedNode.detail}</p>
            <div className={styles.label}>Ingress restricted by</div>
            <p>{selectedNode.isolatedBy.ingress.join(", ") || "nothing: every connection in is allowed"}</p>
            <div className={styles.label}>Egress restricted by</div>
            <p>{selectedNode.isolatedBy.egress.join(", ") || "nothing: every connection out is allowed"}</p>
            {selectedNode.sample && (
              <div className={styles.actions}>
                <Button plain label="Check from here" onClick={() => onCheck(selectedNode.sample as string, "")} />
                <Button plain label="Check to here" onClick={() => onCheck("", selectedNode.sample as string)} />
              </div>
            )}
          </div>
        ) : selectedEdge ? (
          <div>
            <div className={styles.label}>Allowed flow</div>
            <h3 className={styles.sideName}>
              {nodeById.get(selectedEdge.from)?.name} → {nodeById.get(selectedEdge.to)?.name}
            </h3>
            <p>On {selectedEdge.ports.join(", ")}.</p>
            {selectedEdge.status === "unknown" && (
              <p className={styles.muted}>No policy restricts it: neither side is selected by one.</p>
            )}
            {!byNamespace && (
              <Button
                plain
                label="Explain"
                onClick={() =>
                  onCheck(
                    nodeById.get(selectedEdge.from)?.sample ?? "",
                    nodeById.get(selectedEdge.to)?.sample ?? "",
                    /^\D+ (\d+)$/.exec(selectedEdge.ports[0] ?? "")?.[1],
                  )
                }
              />
            )}
          </div>
        ) : (
          <div>
            <p className={styles.muted}>
              Green: a policy restricts it. Grey: no policy selects it, so everything is allowed. An arrow is a
              connection the policies allow, on the ports it names; a pair without one is denied
              {graph.edges.some((edge) => !edge.restricted) ? "" : ", or allowed without any policy involved"}.
            </p>
            <p className={styles.muted}>
              Select a node or an arrow for its policies. Drag to move, Ctrl+scroll to zoom.
            </p>
          </div>
        )}
      </aside>
    </div>
  );
};
