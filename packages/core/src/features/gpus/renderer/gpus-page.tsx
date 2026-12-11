/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { Spinner } from "@freelensapp/spinner";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import toggleKubeDetailsPaneInjectable from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import nodeStoreInjectable from "../../../renderer/components/nodes/store.injectable";
import podStoreInjectable from "../../../renderer/components/workloads-pods/store.injectable";
import subscribeStoresInjectable from "../../../renderer/kube-watch-api/subscribe-stores.injectable";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import checkResultsInjectable from "../../cluster-checks/renderer/check-results.injectable";
import frameActivityInjectable from "../../frame-activity/renderer/frame-activity.injectable";
import { nodeOfReading, podsOfReading, readingsOfNode } from "../common/attribution";
import { busyPercent, fbTotalOf, formatGpuValue } from "../common/catalog";
import { requestsText } from "../common/resources";
import { gpuRanges, gpuRangeTitles } from "../common/view";
import {
  Bars,
  boundsOf,
  ChartBox,
  Fix,
  GpuTable,
  liveCharts,
  Meter,
  memoryText,
  SourceChips,
  setupNotes,
} from "./gpu-components";
import gpuInventoryInjectable from "./gpu-inventory.injectable";
import styles from "./gpus.module.scss";
import { useGpuView } from "./use-gpu-view";

import type { ToggleKubeDetailsPane } from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import type { OpenAiChat } from "../../ai-chat/renderer/open-ai-chat.injectable";
import type { CheckResultsState } from "../../cluster-checks/renderer/check-results.injectable";
import type { GpuIndex, GpuPod } from "../common/attribution";
import type { GpuReading } from "../common/readings";
import type { GpuNode } from "../common/resources";
import type { GpuRange, GpuView } from "../common/view";
import type { GpuInventory } from "./gpu-inventory.injectable";
import type { GpuViewDependencies } from "./use-gpu-view";

interface Dependencies extends GpuViewDependencies {
  readonly inventory: GpuInventory;
  readonly checkResults: CheckResultsState;
  readonly toggleDetails: ToggleKubeDetailsPane;
  readonly openAiChat: OpenAiChat;
  /** Keeps the nodes and pods loaded while the page is open; returns the unsubscribe. */
  readonly subscribe: () => () => void;
}

/** Few enough rows that the exporters of the nodes in view fit in one round. */
const nodesPerPage = 10;
const podsPerPage = 20;

const askAiMessage =
  "Look at this cluster's GPUs with gpu_health: which are idle while pods hold them, which have errors or throttle, which pods wait for GPUs. Say what to do about each, most urgent first.";

const isGpuFinding = (checkId: string) => checkId.startsWith("gpu-");

const selfLinkOfNode = (name: string) => `/api/v1/nodes/${name}`;

const Tile = ({
  title,
  value,
  note,
  tone,
  onClick,
  testId,
}: {
  title: string;
  value: string;
  note?: string;
  tone?: "warning" | "critical" | "neutral";
  onClick?: () => void;
  testId: string;
}) => {
  const content = (
    <>
      <span className={styles.tileTitle}>{title}</span>
      <span className={styles.tileValue}>{value}</span>
      {note && <span className={styles.tileNote}>{note}</span>}
    </>
  );

  return onClick ? (
    <button
      type="button"
      className={cssNames(styles.tile, tone && styles[tone])}
      onClick={onClick}
      data-testid={testId}
    >
      {content}
    </button>
  ) : (
    <div className={cssNames(styles.tile, tone && styles[tone])} data-testid={testId}>
      {content}
    </div>
  );
};

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });

const Tiles = ({
  view,
  index,
  findings,
}: {
  view: GpuView | undefined;
  index: GpuIndex;
  findings: { checkId: string; severity: string }[];
}) => {
  const nodes = [...index.nodes.values()];
  const gpus = nodes.reduce((sum, { gpus: count }) => sum + count, 0);
  const allocatable = nodes.reduce(
    (sum, node) =>
      sum + node.resources.filter(({ device }) => device).reduce((total, each) => total + each.allocatable, 0),
    0,
  );
  const allocated = [...index.podsByNode.values()].flat().reduce((sum, { devices }) => sum + devices, 0);
  const models = [...new Set(nodes.map(({ model }) => model).filter(Boolean))];
  const fleet = view?.fleet;
  const idle = findings.filter(({ checkId }) => checkId === "gpu-idle").length;
  const problems = findings.filter(({ checkId }) => !["gpu-idle", "gpu-pending"].includes(checkId));
  const critical = problems.some(({ severity }) => severity === "critical");
  const sampled =
    fleet?.source === "exporters" && fleet.nodesSampled !== undefined && fleet.nodesSampled < nodes.length
      ? `${fleet.nodesSampled} of ${nodes.length} nodes`
      : undefined;

  return (
    <div className={styles.tiles} data-testid="gpus-tiles">
      <Tile
        title="GPUs"
        value={String(gpus)}
        note={[`${nodes.length} node${nodes.length === 1 ? "" : "s"}`, models.slice(0, 2).join(", ")]
          .filter(Boolean)
          .join(" · ")}
        tone="neutral"
        testId="gpus-tile-count"
      />
      <Tile
        title="Allocated"
        value={`${allocated} of ${allocatable}`}
        note="asked for by pods"
        tone="neutral"
        testId="gpus-tile-allocated"
      />
      <Tile
        title="Busy"
        value={fleet?.busyAvg !== undefined ? formatGpuValue("percent", fleet.busyAvg) : "–"}
        note={[fleet?.busyP95 !== undefined ? `p95 ${formatGpuValue("percent", fleet.busyP95)}` : undefined, sampled]
          .filter(Boolean)
          .join(" · ")}
        tone="neutral"
        testId="gpus-tile-busy"
      />
      <Tile
        title="Memory"
        value={fleet?.fbUsed !== undefined ? formatGpuValue("bytes", fleet.fbUsed) : "–"}
        note={fleet?.fbTotal ? `of ${formatGpuValue("bytes", fleet.fbTotal)}` : sampled}
        tone="neutral"
        testId="gpus-tile-memory"
      />
      <Tile
        title="Idle"
        value={String(idle)}
        note="pods holding idle GPUs"
        tone={idle > 0 ? "warning" : undefined}
        onClick={() => scrollTo("gpus-pods")}
        testId="gpus-tile-idle"
      />
      <Tile
        title="Problems"
        value={String(problems.length)}
        note="errors, throttling, health"
        tone={critical ? "critical" : problems.length > 0 ? "warning" : undefined}
        onClick={() => scrollTo("gpus-nodes")}
        testId="gpus-tile-problems"
      />
      <Tile
        title="Pending"
        value={String(index.pending.length)}
        note="pods waiting for GPUs"
        tone={index.pending.length > 0 ? "warning" : undefined}
        onClick={() => scrollTo("gpus-pending")}
        testId="gpus-tile-pending"
      />
    </div>
  );
};

const Pager = ({
  page,
  pages,
  onPage,
  testId,
}: {
  page: number;
  pages: number;
  onPage: (page: number) => void;
  testId: string;
}) =>
  pages <= 1 ? null : (
    <div className={styles.pager} data-testid={testId}>
      <button type="button" className={styles.inlineLink} disabled={page === 0} onClick={() => onPage(page - 1)}>
        <Icon material="chevron_left" small />
      </button>
      <span className={styles.muted}>{`${page + 1} of ${pages}`}</span>
      <button type="button" className={styles.inlineLink} disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
        <Icon material="chevron_right" small />
      </button>
    </div>
  );

interface NodeRowProps {
  readonly node: GpuNode;
  readonly index: GpuIndex;
  readonly readings: readonly GpuReading[];
  readonly problems: number;
  readonly severity?: "warning" | "critical";
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenNode: () => void;
  readonly onOpenPod: (pod: GpuPod) => void;
}

const NodeRow = ({
  node,
  index,
  readings,
  problems,
  severity,
  expanded,
  onToggle,
  onOpenNode,
  onOpenPod,
}: NodeRowProps) => {
  const busy = readings.map(({ values }) => busyPercent(values));
  const known = busy.filter((value): value is number => value !== undefined);
  const used = readings.reduce((sum, { values }) => sum + (values.fbUsed ?? 0), 0);
  const total = readings.reduce((sum, { values }) => sum + (fbTotalOf(values) ?? 0), 0);
  const temps = readings.flatMap(({ values }) => (values.temp === undefined ? [] : [values.temp]));
  const power = readings.reduce((sum, { values }) => sum + (values.power ?? 0), 0);
  const allocated = (index.podsByNode.get(node.name) ?? []).reduce((sum, { devices }) => sum + devices, 0);

  return (
    <>
      <tr data-testid="gpus-node-row">
        <td>
          <button type="button" className={styles.inlineLink} onClick={onToggle} aria-expanded={expanded}>
            <Icon material={expanded ? "expand_more" : "chevron_right"} small />
          </button>
          <button type="button" className={styles.inlineLink} onClick={onOpenNode}>
            {node.name}
          </button>
          {!node.ready && <span className={cssNames(styles.flag, styles.warning)}> not ready</span>}
        </td>
        <td>{node.model ?? readings[0]?.model ?? "–"}</td>
        <td>
          {`${allocated} of ${node.gpus}`}
          {node.migInstances > 0 && ` · ${node.migInstances} MIG`}
          {node.unhealthy > 0 && (
            <span className={cssNames(styles.flag, styles.warning)}>{` ${node.unhealthy} unhealthy`}</span>
          )}
        </td>
        <td>
          {known.length > 0 ? (
            <>
              <Bars values={busy} />
              {formatGpuValue("percent", known.reduce((sum, value) => sum + value, 0) / known.length)}
            </>
          ) : (
            "–"
          )}
        </td>
        <td>
          {readings.length > 0 ? (
            <>
              <Meter fraction={total ? used / total : undefined} />
              {memoryText(used, total || undefined)}
            </>
          ) : (
            "–"
          )}
        </td>
        <td>{temps.length > 0 ? formatGpuValue("celsius", Math.max(...temps)) : "–"}</td>
        <td>{readings.some(({ values }) => values.power !== undefined) ? formatGpuValue("watts", power) : "–"}</td>
        <td className={severity ? styles[severity] : undefined}>{problems > 0 ? problems : "–"}</td>
      </tr>
      {expanded && (
        <tr className={styles.sub}>
          <td colSpan={8}>
            {readings.length > 0 ? (
              <GpuTable readings={readings} index={index} node={node.name} onOpenPod={onOpenPod} />
            ) : (
              <span className={styles.muted}>No values for this node's GPUs yet.</span>
            )}
          </td>
        </tr>
      )}
    </>
  );
};

const NonInjectedGpusPage = observer((props: Dependencies) => {
  const { inventory, checkResults, toggleDetails, openAiChat } = props;
  const [range, setRange] = useState<GpuRange>("live");
  const [nodePage, setNodePage] = useState(0);
  const [podPage, setPodPage] = useState(0);
  const [preferExporters, setPreferExporters] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => props.subscribe(), []);

  const index = inventory.index.get();
  const findings = checkResults.visible.get().filter(({ checkId }) => isGpuFinding(checkId));
  const problemsOf = (kind: string, name: string, namespace?: string) =>
    findings.filter(
      (finding) =>
        finding.kind === kind &&
        finding.name === name &&
        finding.namespace === namespace &&
        !["gpu-idle", "gpu-pending"].includes(finding.checkId),
    );
  const nodes = [...index.nodes.values()].toSorted(
    (left, right) =>
      problemsOf("Node", right.name).length - problemsOf("Node", left.name).length ||
      left.name.localeCompare(right.name),
  );
  const nodePages = Math.max(1, Math.ceil(nodes.length / nodesPerPage));
  const shownNodes = nodes.slice(nodePage * nodesPerPage, (nodePage + 1) * nodesPerPage);
  const idleByPod = new Map(
    findings
      .filter(({ checkId }) => checkId === "gpu-idle")
      .map((finding) => [`${finding.namespace}/${finding.name}`, finding]),
  );
  const pods = [...index.podsByNode.values()]
    .flat()
    .toSorted(
      (left, right) =>
        Number(idleByPod.has(`${right.namespace}/${right.name}`)) -
          Number(idleByPod.has(`${left.namespace}/${left.name}`)) ||
        `${left.namespace}/${left.name}`.localeCompare(`${right.namespace}/${right.name}`),
    );
  const podPages = Math.max(1, Math.ceil(pods.length / podsPerPage));
  const shownPods = pods.slice(podPage * podsPerPage, (podPage + 1) * podsPerPage);
  const nodesInView = [
    ...new Set([...shownNodes.map(({ name }) => name), ...shownPods.flatMap(({ node }) => (node ? [node] : []))]),
  ];
  const view = useGpuView(
    props,
    () => inventory.index.get(),
    () => (index.nodes.size > 0 ? { range, nodes: nodesInView, preferExporters, sweep: true } : undefined),
    JSON.stringify([range, preferExporters, nodesInView]),
  );
  const readings = view?.readings ?? [];
  const readingsOf = (node: string) => readingsOfNode(index, node, readings);
  const podReadings = (pod: GpuPod) =>
    readingsOf(pod.node ?? "").filter((reading) =>
      podsOfReading(index, nodeOfReading(index, reading), reading).some((each) => each === pod),
    );
  const notes = setupNotes(view ?? undefined, index, nodesInView);
  const bothSources =
    view?.sources.find(({ id }) => id === "prometheus")?.state !== "unavailable" && index.exporters.size > 0;
  const prometheusAvailable = view?.sources.some(({ id, state }) => id === "prometheus" && state !== "unavailable");
  const openPod = (pod: GpuPod) => {
    const selfLink = (pod.pod as unknown as { selfLink?: string }).selfLink;

    if (selfLink) toggleDetails(selfLink);
  };

  if (!inventory.nodesLoaded.get() && index.nodes.size === 0) {
    return (
      <TabLayout scrollable>
        <Spinner center />
      </TabLayout>
    );
  }

  return (
    <TabLayout scrollable>
      <div className={styles.page} data-testid="gpus-page">
        <div className={styles.header}>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className={styles.title}>GPUs</h2>
            <div className="ml-auto flex items-center gap-2">
              {bothSources && (
                <label
                  className={styles.muted}
                  title="Read Live values from the exporters of the nodes in view: fresher than Prometheus's scrape"
                >
                  <input
                    type="checkbox"
                    checked={preferExporters}
                    onChange={(event) => setPreferExporters(event.target.checked)}
                    data-testid="gpus-prefer-exporters"
                  />{" "}
                  Live from exporters
                </label>
              )}
              <div className={styles.ranges} role="group" aria-label="Time range">
                {gpuRanges.map((each) => {
                  const disabled = each !== "live" && !prometheusAvailable;

                  return (
                    <button
                      type="button"
                      key={each}
                      disabled={disabled}
                      title={disabled ? "Ranges come from the cluster's Prometheus" : undefined}
                      aria-pressed={range === each}
                      className={cssNames(styles.range, { [styles.active]: range === each })}
                      onClick={() => setRange(each)}
                      data-testid={`gpus-range-${each}`}
                    >
                      {gpuRangeTitles[each]}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className={styles.askAi}
                onClick={() => void openAiChat(undefined, askAiMessage)}
                data-testid="gpus-ask-ai"
              >
                <Icon material="auto_awesome" small />
                Ask AI
              </button>
            </div>
          </div>
          {view && <SourceChips view={view} />}
        </div>
        {notes.length > 0 && (
          <div className={styles.notes} data-testid="gpus-notes">
            {notes.map((note) => (
              <div key={note.id} data-testid={`gpus-note-${note.id}`}>
                <p>{note.text}</p>
                {note.fix && note.fix.text && <Fix fix={note.fix} />}
              </div>
            ))}
          </div>
        )}
        {index.nodes.size === 0 ? (
          <p className={styles.muted}>This cluster has no node with GPUs.</p>
        ) : (
          <>
            <Tiles view={view ?? undefined} index={index} findings={findings} />
            {view === undefined && <Spinner />}
            {view && (
              <div className={styles.charts}>
                {(range === "live" ? [] : view.charts).map((chart) => (
                  <ChartBox key={chart.id} chart={chart} bounds={boundsOf(range)} />
                ))}
                {range !== "live" && view.historyNote && <p className={styles.muted}>{view.historyNote}</p>}
              </div>
            )}
            <section className={styles.section} id="gpus-nodes">
              <h3>
                Nodes
                <Pager page={nodePage} pages={nodePages} onPage={setNodePage} testId="gpus-nodes-pager" />
              </h3>
              <div className={styles.tableWrap}>
                <table className={styles.table} data-testid="gpus-nodes">
                  <thead>
                    <tr>
                      <th>Node</th>
                      <th>Model</th>
                      <th>Allocated</th>
                      <th>Busy</th>
                      <th>Memory</th>
                      <th>Temp</th>
                      <th>Power</th>
                      <th>Problems</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownNodes.map((node) => {
                      const problems = problemsOf("Node", node.name);

                      return (
                        <NodeRow
                          key={node.name}
                          node={node}
                          index={index}
                          readings={readingsOf(node.name)}
                          problems={problems.length}
                          {...(problems.length > 0
                            ? {
                                severity: problems.some(({ severity }) => severity === "critical")
                                  ? "critical"
                                  : "warning",
                              }
                            : {})}
                          expanded={expanded.has(node.name)}
                          onToggle={() => {
                            const next = new Set(expanded);

                            if (next.has(node.name)) next.delete(node.name);
                            else next.add(node.name);
                            setExpanded(next);
                          }}
                          onOpenNode={() => toggleDetails(selfLinkOfNode(node.name))}
                          onOpenPod={openPod}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
            <section className={styles.section} id="gpus-pods">
              <h3>
                Pods using GPUs
                <span className={styles.muted}>{pods.length}</span>
                <Pager page={podPage} pages={podPages} onPage={setPodPage} testId="gpus-pods-pager" />
              </h3>
              {pods.length === 0 ? (
                <p className={styles.muted}>
                  {inventory.podsLoaded.get() ? "No pod holds a GPU." : "Loading the pods…"}
                </p>
              ) : (
                <div className={styles.tableWrap}>
                  <table className={styles.table} data-testid="gpus-pods">
                    <thead>
                      <tr>
                        <th>Pod</th>
                        <th>GPUs</th>
                        <th>Node</th>
                        <th>Busy</th>
                        <th>Memory</th>
                        <th>State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownPods.map((pod) => {
                        const own = podReadings(pod);
                        const busy = own.flatMap(({ values }) => {
                          const value = busyPercent(values);

                          return value === undefined ? [] : [value];
                        });
                        const used = own.reduce((sum, { values }) => sum + (values.fbUsed ?? 0), 0);
                        const idle = idleByPod.get(`${pod.namespace}/${pod.name}`);

                        return (
                          <tr key={`${pod.namespace}/${pod.name}`} data-testid="gpus-pod-row">
                            <td>
                              <button type="button" className={styles.inlineLink} onClick={() => openPod(pod)}>
                                {`${pod.namespace}/${pod.name}`}
                              </button>
                            </td>
                            <td>{requestsText(pod.requests)}</td>
                            <td>{pod.node}</td>
                            <td>{busy.length > 0 ? formatGpuValue("percent", Math.max(...busy)) : "–"}</td>
                            <td>{own.length > 0 ? formatGpuValue("bytes", used) : "–"}</td>
                            <td className={idle ? styles.warning : undefined} title={idle?.message}>
                              {idle ? "idle" : pod.phase === "Running" ? "–" : pod.phase}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section className={styles.section} id="gpus-pending">
              <h3>
                Waiting for GPUs
                <span className={styles.muted}>{index.pending.length}</span>
              </h3>
              {index.pending.length === 0 ? (
                <p className={styles.muted}>No pod waits for GPUs.</p>
              ) : (
                <div className={styles.tableWrap}>
                  <table className={styles.table} data-testid="gpus-pending">
                    <tbody>
                      {index.pending.slice(0, podsPerPage).map((pod) => {
                        const condition = (
                          pod.pod.status?.conditions as { type: string; message?: string }[] | undefined
                        )?.find(({ type }) => type === "PodScheduled");

                        return (
                          <tr key={`${pod.namespace}/${pod.name}`}>
                            <td>
                              <button type="button" className={styles.inlineLink} onClick={() => openPod(pod)}>
                                {`${pod.namespace}/${pod.name}`}
                              </button>
                            </td>
                            <td>{requestsText(pod.requests)}</td>
                            <td className={styles.muted}>{condition?.message ?? ""}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {index.pending.length > podsPerPage && (
                    <p className={styles.muted}>{`${index.pending.length - podsPerPage} more`}</p>
                  )}
                </div>
              )}
            </section>
            {range === "live" && view && shownNodes.length > 0 && readings.length > 0 && (
              <div className={styles.charts}>
                {liveCharts(
                  view,
                  shownNodes.flatMap(({ name }) => readingsOf(name)),
                  true,
                ).map((chart) => (
                  <ChartBox key={chart.id} chart={chart} bounds={boundsOf("live")} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </TabLayout>
  );
});

export const GpusPage = withInjectables<Dependencies>(NonInjectedGpusPage, {
  getProps: (di, props) => {
    const subscribeStores = di.inject(subscribeStoresInjectable);
    const context = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
    const nodeStore = di.inject(nodeStoreInjectable);
    const podStore = di.inject(podStoreInjectable);

    return {
      ...props,
      requestFromChannel: di.inject(requestFromChannelInjectionToken),
      clusterId: di.inject(hostedClusterIdInjectable),
      frameActivity: di.inject(frameActivityInjectable),
      inventory: di.inject(gpuInventoryInjectable),
      checkResults: di.inject(checkResultsInjectable),
      toggleDetails: di.inject(toggleKubeDetailsPaneInjectable),
      openAiChat: di.inject(openAiChatInjectable),
      subscribe: () =>
        subscribeStores([nodeStore, podStore], {
          followAllNamespaces: !context.hasSelectedAll,
          onLoadFailure: () => {},
        }),
    };
  },
});
