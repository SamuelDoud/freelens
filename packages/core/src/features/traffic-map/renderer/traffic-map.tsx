/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { reaction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useMemo, useRef, useState } from "react";
import showDetailsInjectable from "../../../renderer/components/kube-detail-params/show-details.injectable";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import { SelectionFilter } from "../../../renderer/components/namespaces/namespace-select-filter";
import isSelectionModifierKeyInjectable from "../../../renderer/components/namespaces/namespace-select-filter-model/is-selection-modifier-key.injectable";
import createStorageInjectable from "../../../renderer/utils/create-storage/create-storage.injectable";
import trafficMapMarkersInjectable from "../../load-balancers/renderer/traffic-map-markers.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { backendsOfRule } from "../common/describe-route-answer";
import { namespacedName } from "../common/gateway-api";
import { buildTrafficGraph } from "../common/graph-model";
import { displayHostname } from "../common/hostnames";
import { filterGraph, limitGraph } from "../common/limit-graph";
import { routeFor } from "../common/route-for";
import { resolveAttachments } from "../common/topology";
import { GraphCanvas, nodeHeight, nodeWidth } from "./graph-canvas";
import { requestLayout, startLayouts } from "./layout-client";
import styles from "./traffic-map.module.scss";
import { TrafficMapFilters } from "./traffic-map-filters";
import trafficMapSourceInjectable from "./traffic-map-source.injectable";
import { setTrafficMap, trafficMapLoads } from "./turn-on";

import type { ShowDetails } from "../../../renderer/components/kube-detail-params/show-details.injectable";
import type { IsSelectionModifierKey } from "../../../renderer/components/namespaces/namespace-select-filter-model/is-selection-modifier-key.injectable";
import type { CreateStorage } from "../../../renderer/utils/create-storage/create-storage.injectable";
import type { TrafficMapMarkers } from "../../load-balancers/renderer/traffic-map-markers.injectable";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { TrafficInputs } from "../common/gateway-api";
import type { GraphNode, TrafficGraph } from "../common/graph-model";
import type { GraphFilter } from "../common/limit-graph";
import type { RouteAnswer, RouteRequest } from "../common/route-for";
import type { Selection } from "./graph-canvas";
import type { LayoutResult } from "./layout";
import type { StoredTrafficMapView } from "./traffic-map-filters";
import type { TrafficMapSource } from "./traffic-map-source.injectable";

interface Dependencies {
  source: TrafficMapSource;
  state: UserPreferencesState;
  showDetails: ShowDetails;
  createStorage: CreateStorage;
  isSelectionModifierKey: IsSelectionModifierKey;
  markers: TrafficMapMarkers;
}

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

// FNV-1a: a short key of the shown topology, so that only a change of it lays the graph out again.
const hashOf = (text: string) => {
  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(36);
};

const parseHeaders = (text: string) =>
  Object.fromEntries(
    text
      .split(/[,\n]/)
      .map((part) => part.split(":"))
      .filter(([name, ...value]) => name?.trim() && value.length)
      .map(([name, ...value]) => [name.trim(), value.join(":").trim()]),
  );

/** The nodes and edges a request goes through, for each way in that has a winning rule. */
const highlightsOf = (answer: RouteAnswer | undefined, inputs: TrafficInputs | undefined) => {
  const lit = new Set<string>();

  if (!answer || !inputs) return lit;

  for (const entry of answer.entries) {
    const gatewayKey = namespacedName(entry.gateway.metadata.namespace, entry.gateway.metadata.name);
    const gatewayId = `gateway:${gatewayKey}`;
    const listenerId = `listener:${gatewayKey}/${entry.listener.name}`;

    lit.add(gatewayId).add(listenerId).add(`${gatewayId}->${listenerId}`);
    lit.add(`class:${entry.gateway.spec?.gatewayClassName}->${gatewayId}`);

    if (!entry.winner) continue;

    const { route } = entry.winner;
    const routeId = `route:${route.kind}:${namespacedName(route.metadata.namespace, route.metadata.name)}`;

    lit.add(routeId).add(`${listenerId}->${routeId}`);

    for (const backend of backendsOfRule(route, entry.winner.ruleIndex, inputs.referenceGrants, inputs.service)) {
      const backendId = `svc:gateway:${backend.namespace}/${backend.name}`;

      lit.add(backendId).add(`${routeId}->${backendId}`);
    }
  }

  return lit;
};

const StatusDot = ({ status }: { status: string }) => <span className={cssNames(styles.dot, styles[status])} />;

const RouteAnswerView = ({ answer, onSelect }: { answer: RouteAnswer; onSelect: (id: string) => void }) => (
  <div className={styles.answer} data-testid="traffic-map-answer">
    {answer.entries.length === 0 && (
      <p>
        No HTTP or HTTPS listener of any Gateway takes {answer.host}
        {answer.port !== undefined ? ` on port ${answer.port}` : ""}.
      </p>
    )}
    {answer.entries.map((entry) => {
      const gatewayKey = namespacedName(entry.gateway.metadata.namespace, entry.gateway.metadata.name);
      const routeKey =
        entry.winner && namespacedName(entry.winner.route.metadata.namespace, entry.winner.route.metadata.name);

      return (
        <div key={`${gatewayKey}/${entry.listener.name}`} className={styles.entry}>
          <div>
            <button
              type="button"
              className={styles.link}
              onClick={() => onSelect(`listener:${gatewayKey}/${entry.listener.name}`)}
            >
              {gatewayKey} · {entry.listener.name}
            </button>{" "}
            <span className={styles.muted}>
              {entry.listener.protocol} :{entry.listener.port} {displayHostname(entry.listener.hostname)}
            </span>
          </div>
          {entry.winner ? (
            <div className={styles.winner}>
              <StatusDot status="ok" />
              <button type="button" className={styles.link} onClick={() => onSelect(`route:HTTPRoute:${routeKey}`)}>
                HTTPRoute {routeKey}
              </button>{" "}
              rule {entry.winner.ruleIndex + 1}
              <span className={styles.muted}> ({entry.winner.match || "every request"})</span>
              {entry.implementationSpecific && (
                <span className={styles.muted}> — order up to the implementation (regular expression)</span>
              )}
            </div>
          ) : (
            <div className={styles.winner}>
              <StatusDot status="error" /> No rule matches: the request gets a 404.
            </div>
          )}
          {entry.candidates.length > 0 && (
            <ul className={styles.candidates}>
              {entry.candidates.map((candidate) => (
                <li
                  key={`${candidate.route.metadata.namespace}/${candidate.route.metadata.name}#${candidate.ruleIndex}`}
                >
                  {namespacedName(candidate.route.metadata.namespace, candidate.route.metadata.name)} rule{" "}
                  {candidate.ruleIndex + 1}: <span className={styles.muted}>{candidate.why}</span>
                </li>
              ))}
              {entry.omitted > 0 && <li className={styles.muted}>and {entry.omitted} more</li>}
            </ul>
          )}
          {entry.otherHostRoutes > 0 && (
            <div className={styles.muted}>
              {entry.otherHostRoutes} other routes on this listener serve only other hostnames.
            </div>
          )}
          {entry.passedOver.length > 0 && (
            <div className={styles.muted}>
              Also takes the host, less specifically: {entry.passedOver.map(({ name }) => name).join(", ")}
            </div>
          )}
        </div>
      );
    })}
    {answer.unserved.map(({ gateway, reason }) => (
      <div key={namespacedName(gateway.metadata.namespace, gateway.metadata.name)} className={styles.muted}>
        <StatusDot status="error" /> Gateway {namespacedName(gateway.metadata.namespace, gateway.metadata.name)} has a
        listener for the host but serves nothing: {reason}.
      </div>
    ))}
  </div>
);

const NonInjectedTrafficMap = observer(
  ({ source, state, showDetails, createStorage, isSelectionModifierKey, markers }: Dependencies) => {
    const [inputs, setInputs] = useState<TrafficInputs>();
    const [graph, setGraph] = useState<TrafficGraph>();
    const filters = useMemo(
      () =>
        new TrafficMapFilters(
          createStorage<StoredTrafficMapView>("traffic_map_view", { namespaces: [], endpoints: "off" }),
          isSelectionModifierKey,
        ),
      [],
    );
    const selectedNamespaces = filters.namespaces.selected;
    const namespace = selectedNamespaces.join("\n");
    const gateway = filters.gatewayFilter;
    const [selection, setSelection] = useState<Selection>();
    // The view it was laid out for: the canvas places the map again only when that changes.
    const [layout, setLayout] = useState<{ key: string; view: string; result: LayoutResult }>();
    const [layoutError, setLayoutError] = useState<string>();
    const [form, setForm] = useState({ host: "", path: "/", method: "GET", headers: "" });
    const [request, setRequest] = useState<RouteRequest>();
    const latestLayout = useRef("");

    useEffect(() => source.open(), [source]);
    useEffect(() => markers.open(), [markers]);
    useEffect(() => startLayouts(), []);

    // Built again at most once a second, however many watch events arrive.
    useEffect(
      () =>
        reaction(
          () => ({ inputs: source.inputs(), lookups: source.lookups.get(), markers: markers.version.get() }),
          ({ inputs: current }) => {
            setInputs(current);
            setGraph(buildTrafficGraph({ ...current, loadBalancer: markers.verdicts(current) }));
          },
          { delay: 1000, fireImmediately: true },
        ),
      [source],
    );

    const attachments = useMemo(() => (inputs ? resolveAttachments(inputs) : []), [inputs]);
    const answer = useMemo(
      () => (inputs && request ? routeFor(inputs, attachments, request) : undefined),
      [inputs, attachments, request],
    );
    const highlighted = useMemo(() => highlightsOf(answer, inputs), [answer, inputs]);
    const filter = useMemo<GraphFilter>(
      () => ({
        ...(namespace ? { namespaces: new Set(namespace.split("\n")) } : {}),
        ...(gateway ? { gateway } : {}),
      }),
      [namespace, gateway],
    );
    const limited = useMemo(() => graph && limitGraph(graph, filter), [graph, filter]);
    const topologyKey = useMemo(
      () =>
        limited
          ? hashOf(
              `${limited.nodes
                .map(({ id }) => id)
                .sort()
                .join("\n")}\n\n${limited.edges
                .map(({ id }) => id)
                .sort()
                .join("\n")}`,
            )
          : "",
      [limited],
    );

    useEffect(() => {
      if (!limited || layout?.key === topologyKey) return;

      latestLayout.current = topologyKey;

      const view = `${namespace}\n${gateway}`;

      const lanes = (["gateway", "ingress"] as const).map((lane) => {
        const nodes = limited.nodes.filter((node) => node.lane === lane);
        const ids = new Set(nodes.map(({ id }) => id));

        return {
          lane,
          nodes: nodes.map(({ id }) => ({ id, width: nodeWidth, height: nodeHeight })),
          edges: limited.edges
            .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
            .map(({ id, from, to }) => ({ id, from, to })),
        };
      });

      requestLayout(lanes)
        .then((result) => {
          if (latestLayout.current === topologyKey) {
            setLayout({ key: topologyKey, view, result });
            setLayoutError(undefined);
          }
        })
        .catch((error: Error) => {
          if (latestLayout.current === topologyKey) setLayoutError(error.message);
        });
    }, [topologyKey]);

    const filtered = useMemo(() => (graph ? filterGraph(graph, filter) : undefined), [graph, filter]);
    const endpointsMode = filters.mode;
    const serviceNamespaces = useMemo(
      () =>
        [
          ...new Set(
            (filtered?.nodes ?? []).flatMap((node) =>
              node.kind === "Service" && node.namespace ? [node.namespace] : [],
            ),
          ),
        ].sort(),
      [filtered],
    );
    const serviceNamespacesKey = serviceNamespaces.join("\n");

    // Reads what is missing, once per namespace; nothing is read while the selector says none.
    useEffect(() => {
      source.showEndpoints(endpointsMode, serviceNamespaces);
    }, [source, endpointsMode, serviceNamespacesKey]);
    useEffect(() => () => source.showEndpoints("off", []), [source]);

    const status = source.status.get();
    const endpointsStatus = source.endpointsStatus.get();
    const nodeById = useMemo(() => new Map((graph?.nodes ?? []).map((node) => [node.id, node])), [graph]);
    const selectedNode = selection?.type === "node" ? nodeById.get(selection.id) : undefined;
    const selectedEdge = selection?.type === "edge" ? graph?.edges.find((edge) => edge.id === selection.id) : undefined;
    const shownIds = useMemo(() => new Set(limited?.nodes.map(({ id }) => id)), [limited]);
    const problems = useMemo(
      () =>
        (filtered?.nodes ?? [])
          .filter((node) => node.status === "error" || node.status === "warning")
          .sort((left, right) =>
            left.status === right.status ? left.id.localeCompare(right.id) : left.status === "error" ? -1 : 1,
          ),
      [filtered],
    );
    const namespaces = useMemo(
      () =>
        [
          ...new Set(
            (graph?.nodes ?? []).map((node) => node.namespace).filter((name): name is string => Boolean(name)),
          ),
        ].sort(),
      [graph],
    );
    const gateways = useMemo(() => (graph?.nodes ?? []).filter((node) => node.kind === "Gateway"), [graph]);

    useEffect(
      () =>
        filters.offer(
          namespaces,
          gateways.map((node) => ({ id: node.id, label: namespacedName(node.namespace, node.name) })),
        ),
      [filters, namespaces, gateways],
    );
    const counts = useMemo(() => {
      const kinds = new Map<string, number>();

      for (const node of graph?.nodes ?? []) kinds.set(node.kind, (kinds.get(node.kind) ?? 0) + 1);

      return kinds;
    }, [graph]);
    const routeCount = ["HTTPRoute", "GRPCRoute", "TLSRoute", "TCPRoute", "UDPRoute"].reduce(
      (sum, kind) => sum + (counts.get(kind) ?? 0),
      0,
    );

    const open = (node: GraphNode) => {
      const selfLink = node.object && source.selfLinkOf(node.object);

      if (selfLink) showDetails(selfLink);
    };

    const select = (id: string) => {
      const node = nodeById.get(id);

      if (node && !shownIds.has(id)) filters.showNamespace(node.namespace ?? "");

      setSelection({ type: "node", id });
    };

    return (
      <TabLayout>
        <div className={styles.page} data-testid="traffic-map">
          <div className={styles.toolbar}>
            <h2 className={styles.title}>Traffic Map</h2>
            <span className={styles.muted} data-testid="traffic-map-counts">
              {counts.get("Gateway") ?? 0} Gateways · {routeCount} routes · {counts.get("Ingress") ?? 0} Ingresses
            </span>
            <SelectionFilter
              id="traffic-map-namespace"
              testId="traffic-map-namespace"
              model={filters.namespaceModel}
              placeholder={filters.namespacePlaceholder}
            />
            <SelectionFilter
              id="traffic-map-gateway"
              testId="traffic-map-gateway"
              model={filters.gatewayModel}
              placeholder={filters.gatewayPlaceholder}
            />
            <SelectionFilter
              id="traffic-map-endpoints"
              testId="traffic-map-endpoints"
              model={filters.endpointsModel}
              placeholder={filters.endpointsPlaceholder}
            />
            <Button
              plain
              label="Refresh"
              tooltip="Read the Services and the endpoints again"
              onClick={() => {
                source.refresh();
                markers.refresh();
              }}
            />
            <Button
              plain
              label="Turn off"
              tooltip={trafficMapLoads}
              onClick={() => setTrafficMap(state, false)}
              data-testid="traffic-map-turn-off"
            />
          </div>
          <form
            className={styles.lookup}
            onSubmit={(event) => {
              event.preventDefault();

              if (form.host.trim()) {
                setRequest({
                  host: form.host,
                  path: form.path,
                  method: form.method,
                  headers: parseHeaders(form.headers),
                });
              }
            }}
          >
            <span className={styles.lookupTitle}>Which route serves</span>
            <select
              aria-label="Method"
              value={form.method}
              onChange={(event) => setForm({ ...form, method: event.target.value })}
            >
              {methods.map((method) => (
                <option key={method}>{method}</option>
              ))}
            </select>
            <input
              aria-label="Host"
              placeholder="host, e.g. shop.example.com, https://shop.example.com or shop.example.com:8443"
              value={form.host}
              onChange={(event) => setForm({ ...form, host: event.target.value })}
              className={styles.host}
              data-testid="traffic-map-host"
            />
            <input
              aria-label="Path"
              placeholder="/path?query"
              value={form.path}
              onChange={(event) => setForm({ ...form, path: event.target.value })}
              className={styles.path}
              data-testid="traffic-map-path"
            />
            <input
              aria-label="Headers"
              placeholder="headers, e.g. x-env: canary, user: a"
              value={form.headers}
              onChange={(event) => setForm({ ...form, headers: event.target.value })}
              className={styles.headers}
            />
            <Button primary type="submit" label="Find" disabled={!form.host.trim()} data-testid="traffic-map-find" />
            {request && <Button plain label="Clear" onClick={() => setRequest(undefined)} />}
          </form>
          {answer && <RouteAnswerView answer={answer} onSelect={select} />}
          {status.kinds.length === 0 && !status.loading && (
            <div className={styles.notice}>
              <Icon material="info" small /> This cluster does not serve the Gateway API: the map shows its Ingresses
              only.
            </div>
          )}
          {status.failures.map((failure) => (
            <div key={failure} className={cssNames(styles.notice, styles.error)}>
              <Icon material="error_outline" small /> {failure}
            </div>
          ))}
          {endpointsMode !== "off" && endpointsStatus.truncated && (
            <div className={styles.notice} data-testid="traffic-map-endpoints-capped">
              <Icon material="filter_list" small /> Showing the first {endpointsStatus.count.toLocaleString()}{" "}
              endpoints: the namespaces in view have more. Choose a namespace to see its endpoints.
            </div>
          )}
          {endpointsMode !== "off" &&
            endpointsStatus.failures.map((failure) => (
              <div key={failure} className={cssNames(styles.notice, styles.error)}>
                <Icon material="error_outline" small /> {failure}
              </div>
            ))}
          {limited && limited.total.nodes > limited.nodes.length && (
            <div className={styles.notice} data-testid="traffic-map-capped">
              <Icon material="filter_list" small /> Showing {limited.nodes.length} of {limited.total.nodes} nodes.
              Choose a namespace or a Gateway to see the rest.
            </div>
          )}
          <div className={styles.body}>
            {!layout || !limited ? (
              <div className={styles.loading}>
                {layoutError ? `The layout failed: ${layoutError}` : <Spinner center />}
              </div>
            ) : limited.nodes.length === 0 ? (
              <div className={styles.loading} data-testid="traffic-map-empty">
                {status.loading ? <Spinner center /> : "No Gateways, routes or Ingresses here."}
              </div>
            ) : (
              <GraphCanvas
                nodes={limited.nodes}
                edges={limited.edges}
                layout={layout.result}
                viewKey={layout.view}
                highlighted={highlighted}
                selection={selection}
                onSelect={setSelection}
                onOpen={open}
              />
            )}
            <aside className={styles.side} data-testid="traffic-map-side">
              {selectedNode ? (
                <NodePanel node={selectedNode} source={source} onOpen={open} />
              ) : selectedEdge ? (
                <div>
                  <div className={styles.sideKind}>Connection</div>
                  <h3 className={styles.sideName}>
                    {nodeById.get(selectedEdge.from)?.name} → {nodeById.get(selectedEdge.to)?.name}
                  </h3>
                  {selectedEdge.refused && <p className={styles.muted}>It carries no traffic.</p>}
                  <Notes notes={selectedEdge.notes} />
                </div>
              ) : (
                <div>
                  <div className={styles.sideKind}>
                    {status.loading
                      ? "Loading…"
                      : problems.length
                        ? `${problems.length} with problems`
                        : "No problems found"}
                  </div>
                  <ul className={styles.problems} data-testid="traffic-map-problems">
                    {problems.slice(0, 200).map((node) => (
                      <li key={node.id}>
                        <button type="button" className={styles.link} onClick={() => select(node.id)}>
                          <StatusDot status={node.status} /> {node.kind} {namespacedName(node.namespace, node.name)}
                        </button>
                        <div className={styles.muted}>
                          {node.notes.find((note) => note.status === node.status)?.text}
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className={styles.hint}>
                    Select a node or a connection to see its status; double-click a node to open its details. Drag or
                    scroll to move the map, Ctrl+scroll to zoom.
                  </p>
                </div>
              )}
            </aside>
          </div>
        </div>
      </TabLayout>
    );
  },
);

const Notes = ({ notes }: { notes: readonly { status: string; text: string }[] }) => (
  <ul className={styles.notes}>
    {notes.map((note, index) => (
      <li key={index}>
        <StatusDot status={note.status} /> {note.text}
      </li>
    ))}
  </ul>
);

const NodePanel = observer(
  ({ node, source, onOpen }: { node: GraphNode; source: TrafficMapSource; onOpen: (node: GraphNode) => void }) => (
    <div data-testid="traffic-map-node-panel">
      <div className={styles.sideKind}>
        <StatusDot status={node.status} /> {node.kind}
        {node.namespace ? ` · ${node.namespace}` : ""}
      </div>
      <h3 className={styles.sideName}>{node.name}</h3>
      {node.detail && <div className={styles.muted}>{node.detail}</div>}
      <div className={styles.actions}>
        {node.object && (
          <Button primary label="Details" onClick={() => onOpen(node)} data-testid="traffic-map-open-details" />
        )}
        {node.serviceKey &&
          (source.isExpanded(node.serviceKey) ? (
            <Button plain label="Hide endpoints" onClick={() => source.collapse(node.serviceKey as string)} />
          ) : (
            <Button
              plain
              label="Show endpoints"
              onClick={() => source.expand(node.serviceKey as string)}
              data-testid="traffic-map-expand"
            />
          ))}
      </div>
      <Notes notes={node.notes} />
      {node.lines && (
        <ul className={styles.lines}>
          {node.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  ),
);

export const TrafficMap = withInjectables<Dependencies>(NonInjectedTrafficMap, {
  getProps: (di) => ({
    source: di.inject(trafficMapSourceInjectable),
    state: di.inject(userPreferencesStateInjectable),
    showDetails: di.inject(showDetailsInjectable),
    createStorage: di.inject(createStorageInjectable),
    isSelectionModifierKey: di.inject(isSelectionModifierKeyInjectable),
    markers: di.inject(trafficMapMarkersInjectable),
  }),
});
