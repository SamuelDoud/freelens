/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { requestFromChannelInjectionToken, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { Spinner } from "@freelensapp/spinner";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { reaction, runInAction } from "mobx";
import { observer } from "mobx-react";
import React, { useEffect, useState } from "react";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { BarChart } from "../../../renderer/components/chart";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import frameActivityInjectable from "../../frame-activity/renderer/frame-activity.injectable";
import { catalogEntry, catalogOfComponent, componentTitles, controlPlaneComponents } from "../common/catalog";
import { controlPlanePauseChannel, controlPlaneViewChannel } from "../common/channels";
import { formatMetric, formatValue, reasonTitles } from "../common/format";
import { HealthDot, healthTitles, ProviderBadge } from "./control-plane-badge";
import styles from "./control-plane-page.module.scss";
import controlPlaneRangeInjectable from "./control-plane-range.injectable";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";

import type { MessageChannel, RequestChannel } from "@freelensapp/messaging";

import type { ChartOptions } from "chart.js";
import type { IObservableValue } from "mobx";

import type { OpenAiChat } from "../../ai-chat/renderer/open-ai-chat.injectable";
import type { FrameActivity } from "../../frame-activity/renderer/frame-activity.injectable";
import type { CatalogId, ControlPlaneComponent, Dimension } from "../common/catalog";
import type { Unavailable } from "../common/provider";
import type {
  ControlPlaneRange,
  ControlPlaneStatus,
  ControlPlaneView,
  DimensionView,
  MetricView,
  ProviderInfo,
  SeriesPoint,
  SourceState,
  StatusCheck,
} from "../common/summary";

type RequestFromChannel = <Request, Response>(
  channel: RequestChannel<Request, Response>,
  request: Request,
) => Promise<Response>;
type SendMessageToChannel = <Message>(channel: MessageChannel<Message>, message: Message) => void;

interface Dependencies {
  readonly requestFromChannel: RequestFromChannel;
  readonly sendMessageToChannel: SendMessageToChannel;
  readonly clusterId: string | undefined;
  readonly range: IObservableValue<ControlPlaneRange>;
  readonly openAiChat: OpenAiChat;
  readonly frameActivity: FrameActivity;
  readonly status: IObservableValue<ControlPlaneStatus | undefined>;
}

export const askAiMessage =
  "Check the health of this cluster's control plane with control_plane_health and tell me what needs attention.";

const rangeTitles: Record<ControlPlaneRange, string> = {
  live: "Live",
  "1h": "1 h",
  "6h": "6 h",
  "24h": "24 h",
  "7d": "7 d",
};

const rangeSeconds: Record<Exclude<ControlPlaneRange, "live">, number> = {
  "1h": 3600,
  "6h": 6 * 3600,
  "24h": 24 * 3600,
  "7d": 7 * 24 * 3600,
};

const dimensionTitles: Record<Dimension, string> = {
  verb: "verb",
  codeClass: "status",
  queue: "queue",
  result: "result",
  requestKind: "kind",
  webhookType: "type",
  rejected: "rejected",
  name: "webhook",
  resource: "resource",
  priorityLevel: "priority level",
  flowSchema: "flow schema",
  reason: "reason",
  operation: "operation",
  errorType: "error",
  zone: "zone",
};

const palette = [
  "#3d90ce",
  "#46cd9e",
  "#ffc63d",
  "#cd465a",
  "#9a6bd8",
  "#e88a3c",
  "#4fc3d9",
  "#a3c94a",
  "#d96fb4",
  "#8d99a6",
];

const metricAnchor = (id: CatalogId) => `control-plane-metric-${id.replace(".", "-")}`;

const scrollTo = (anchor: string) => document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth" });

const statusOfView = (view: ControlPlaneView, previous: ControlPlaneStatus | undefined): ControlPlaneStatus => {
  const latest = (id: CatalogId) => view.metrics.find((metric) => metric.id === id)?.latest;
  const latencyP99 = latest("apiserver.latencyP99");
  const errorRatio = latest("apiserver.errorRatio");

  return {
    provider: view.provider,
    status: view.status,
    ...(previous?.readyz ? { readyz: previous.readyz } : {}),
    latest: {
      at: Date.now(),
      ...(latencyP99 !== undefined ? { latencyP99 } : {}),
      ...(errorRatio !== undefined ? { errorRatio } : {}),
    },
  };
};

/** A view still waiting for a source's first answer is asked for again this soon. */
const pendingPollSeconds = 2;

/**
 * Polls the view while the frame is active (the window shown, and this cluster's frame the one in
 * it), and pauses sampling in main as soon as it is not. Leaving the page only stops the polls:
 * main stops sampling a minute later, so a quick return keeps the series whole.
 */
const useControlPlaneView = (
  { requestFromChannel, sendMessageToChannel, clusterId, frameActivity, status }: Dependencies,
  range: ControlPlaneRange,
) => {
  const [view, setView] = useState<ControlPlaneView | null | undefined>(undefined);

  useEffect(() => {
    if (!clusterId) {
      setView(null);

      return;
    }

    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      clearTimeout(timer);
      timer = undefined;

      if (stopped || inFlight || !frameActivity.get()) return;

      inFlight = true;

      let next: ControlPlaneView | undefined;

      try {
        next = await requestFromChannel(controlPlaneViewChannel, { clusterId, range });

        if (!stopped) {
          setView(next ?? null);

          // The sidebar's dot and the overview's line follow what the page sampled.
          const sampled = next;

          if (sampled) runInAction(() => status.set(statusOfView(sampled, status.get())));
        }
      } catch {
        // The next poll tries again.
      } finally {
        inFlight = false;
      }

      if (!stopped && frameActivity.get()) {
        const pending = next?.sources.some(({ state }) => state === "pending");
        const seconds = pending ? pendingPollSeconds : (next?.intervalSeconds ?? 15);

        timer = setTimeout(() => void poll(), seconds * 1000);
      }
    };

    const stopReaction = reaction(
      () => frameActivity.get(),
      (active) => {
        if (active) {
          void poll();
        } else {
          clearTimeout(timer);
          timer = undefined;
          sendMessageToChannel(controlPlanePauseChannel, { clusterId });
        }
      },
      { fireImmediately: true },
    );

    return () => {
      stopped = true;
      clearTimeout(timer);
      stopReaction();
    };
  }, [clusterId, range]);

  return view;
};

/** The fix to copy: RBAC YAML or a command, with what it costs. */
const Fix = ({ fix }: { fix: NonNullable<Unavailable["fix"]> }) => {
  const [copied, setCopied] = useState(false);

  return (
    <div className={styles.fix}>
      {fix.cost && <p className={styles.muted}>{fix.cost}</p>}
      <pre data-testid="control-plane-fix">{fix.text}</pre>
      <button
        type="button"
        className={styles.linkButton}
        onClick={() => void navigator.clipboard.writeText(fix.text).then(() => setCopied(true))}
      >
        <Icon material="content_copy" small />
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
};

const retryText = (retryAt: number | undefined) =>
  retryAt ? `Tried again at ${new Date(retryAt).toLocaleTimeString()}.` : undefined;

const sourceChipText = (source: SourceState) => {
  switch (source.state) {
    case "available":
      return "✓";
    case "unavailable":
      return source.unavailable ? reasonTitles[source.unavailable.reason].toLowerCase() : "unavailable";
    case "idle":
      // A history source is read when a range is chosen; a fallback when the others lack a metric.
      return source.role === "history" ? "for ranges" : "not needed";
    default:
      return "…";
  }
};

const SourceDetail = ({ source }: { source: SourceState }) => (
  <div className={styles.sourceDetail} data-testid={`control-plane-source-detail-${source.id}`}>
    {source.state === "available" && (
      <p>
        {`Sampled ${source.lastSampleAt ? new Date(source.lastSampleAt).toLocaleTimeString() : ""}`}
        {source.durationMs !== undefined && ` in ${source.durationMs} ms`}
        {source.bytes !== undefined && `, ${formatValue(source.bytes, "bytes")}`}
        {source.intervalSeconds !== undefined && `, every ${source.intervalSeconds} s`}
      </p>
    )}
    {source.state === "pending" && <p>Waiting for the first sample.</p>}
    {source.state === "idle" && <p>A fallback: the sources before it give everything it would.</p>}
    {source.unavailable && (
      <>
        <p>
          <strong>{reasonTitles[source.unavailable.reason]}.</strong> {source.unavailable.message}{" "}
          {retryText(source.unavailable.retryAt)}
        </p>
        {source.unavailable.fix && <Fix fix={source.unavailable.fix} />}
      </>
    )}
  </div>
);

const detectionText = (provider: ProviderInfo) => {
  const parts = [
    provider.signals.length > 0
      ? `Detected from ${provider.signals.map(({ detail }) => detail).join(", ")}`
      : "No cloud provider claims this cluster",
  ];

  if (provider.conflict) parts.push(`${provider.conflict.join(" and ")} claimed it equally`);
  if (provider.cloudHint) parts.push(`nodes run on ${provider.cloudHint.cloud} (${provider.cloudHint.detail})`);

  return parts.join("; ");
};

const Header = ({
  view,
  range,
  onRange,
  onAskAi,
}: {
  view: ControlPlaneView;
  range: ControlPlaneRange;
  onRange: (range: ControlPlaneRange) => void;
  onAskAi: () => void;
}) => {
  const [openSource, setOpenSource] = useState<string | undefined>();
  const { provider } = view;
  const selected = view.sources.find(({ id }) => id === openSource);

  return (
    <div className={styles.header}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className={styles.title}>Control plane</h2>
        <ProviderBadge badge={provider.badge} preview={provider.preview} title={provider.account} />
        <span title={detectionText(provider)} data-testid="control-plane-provider">
          {[provider.name, provider.region, provider.clusterName].filter(Boolean).join(" · ")}
        </span>
        <HealthDot status={view.status} />
        <span className={styles.muted}>{healthTitles[view.status]}</span>
        <div className="ml-auto flex items-center gap-2">
          <div className={styles.ranges} role="group" aria-label="Time range">
            {(Object.keys(rangeTitles) as ControlPlaneRange[]).map((each) => {
              const disabled = each !== "live" && !view.history.available;

              return (
                <button
                  type="button"
                  key={each}
                  disabled={disabled}
                  title={disabled ? view.history.message : undefined}
                  aria-pressed={range === each}
                  className={cssNames(styles.range, { [styles.active]: range === each })}
                  onClick={() => onRange(each)}
                  data-testid={`control-plane-range-${each}`}
                >
                  {rangeTitles[each]}
                </button>
              );
            })}
          </div>
          <button type="button" className={styles.askAi} onClick={onAskAi} data-testid="control-plane-ask-ai">
            <Icon material="auto_awesome" small />
            Ask AI
          </button>
        </div>
      </div>
      <p className={styles.muted}>{detectionText(provider)}</p>
      <div className="flex flex-wrap items-center gap-2" data-testid="control-plane-sources">
        <span className={styles.muted}>Sources</span>
        {view.sources.map((source) => (
          <button
            type="button"
            key={source.id}
            className={cssNames(styles.chip, styles[source.state], { [styles.active]: openSource === source.id })}
            onClick={() => setOpenSource(openSource === source.id ? undefined : source.id)}
            data-testid={`control-plane-source-${source.id}`}
          >
            {source.id} {sourceChipText(source)}
          </button>
        ))}
      </div>
      {selected && <SourceDetail source={selected} />}
      {!view.history.available && view.history.message && (
        <p className={styles.muted} data-testid="control-plane-history-note">
          {view.history.message}
        </p>
      )}
    </div>
  );
};

const metricOf = (view: ControlPlaneView, id: CatalogId) => view.metrics.find((metric) => metric.id === id);

const maxLatest = (metric: MetricView | undefined) => {
  const values = (metric?.byDimension?.[0]?.series ?? [])
    .filter(({ label }) => label !== "other")
    .flatMap(({ latest }) => (latest === undefined ? [] : [latest]));

  return values.length > 0 ? Math.max(...values) : undefined;
};

interface TileProps {
  readonly title: string;
  readonly metric: MetricView | undefined;
  readonly value: string | undefined;
  readonly note?: string;
}

const Tile = ({ title, metric, value, note }: TileProps) => {
  const id = metric?.id;
  const unavailable = metric?.unavailable;

  return (
    <button
      type="button"
      className={cssNames(styles.tile, metric?.severity && styles[metric.severity])}
      onClick={() => id && scrollTo(metricAnchor(id))}
      title={id ? catalogEntry(id).help : undefined}
      data-testid={id ? `control-plane-tile-${id}` : undefined}
    >
      <span className={styles.tileTitle}>{title}</span>
      <span className={styles.tileValue}>{value ?? (unavailable ? reasonTitles[unavailable.reason] : "…")}</span>
      <span className={styles.tileNote}>{[note, metric?.source].filter(Boolean).join(" · ")}</span>
    </button>
  );
};

const latestText = (metric: MetricView | undefined) =>
  metric?.latest !== undefined ? formatMetric(metric.id, metric.latest) : undefined;

const HealthSummary = ({ view }: { view: ControlPlaneView }) => {
  const readyz = metricOf(view, "health.readyz");
  const passing = readyz?.checks?.filter(({ ok }) => ok).length;
  const slowest = metricOf(view, "webhooks.latencyP99");
  const slowestValue = maxLatest(slowest);
  const unscheduled = metricOf(view, "scheduler.unscheduledPods");

  return (
    <div className={styles.tiles} data-testid="control-plane-tiles">
      <Tile
        title="Ready"
        metric={readyz}
        value={readyz?.checks ? (readyz.latest === 1 ? "Ready" : "Not ready") : undefined}
        note={readyz?.checks ? `${passing} of ${readyz.checks.length} checks` : undefined}
      />
      <Tile
        title="Errors"
        metric={metricOf(view, "apiserver.errorRatio")}
        value={latestText(metricOf(view, "apiserver.errorRatio"))}
      />
      <Tile
        title="p99"
        metric={metricOf(view, "apiserver.latencyP99")}
        value={latestText(metricOf(view, "apiserver.latencyP99"))}
      />
      <Tile
        title="APF rejections"
        metric={metricOf(view, "apf.rejectedRate")}
        value={latestText(metricOf(view, "apf.rejectedRate"))}
      />
      <Tile
        title="Storage"
        metric={metricOf(view, "storage.dbSizeBytes")}
        value={latestText(metricOf(view, "storage.dbSizeBytes"))}
      />
      <Tile
        title="Unscheduled pods"
        metric={unscheduled}
        value={latestText(unscheduled)}
        note={catalogEntry("scheduler.unscheduledPods").standIn ? "stand-in" : undefined}
      />
      <Tile
        title="Slowest webhook"
        metric={slowest}
        value={
          slowestValue !== undefined
            ? formatMetric("webhooks.latencyP99", slowestValue)
            : slowest?.source
              ? "none"
              : undefined
        }
        note={slowest?.byDimension?.[0]?.series.find(({ latest }) => latest === slowestValue)?.label}
      />
    </div>
  );
};

const chartOptions = (id: CatalogId): ChartOptions => {
  const { unit, kind } = catalogEntry(id);
  const format = (value: number | string) => formatValue(Number(value), unit, kind);

  return {
    layout: { padding: { left: 8 } },
    scales: { y: { ticks: { callback: format } } },
    plugins: {
      tooltip: {
        callbacks: {
          label: (context) => `${context.dataset.label ?? ""}: ${format(context.parsed.y ?? Number.NaN)}`,
        },
      },
    },
  };
};

const toChartData = (points: readonly SeriesPoint[]) => points.map(([x, y]) => ({ x, y }));

const timeBounds = (view: ControlPlaneView, range: ControlPlaneRange) => {
  const maxTime = Math.round(Date.now() / 1000);

  if (range === "live") {
    return { minTime: view.sampledSince ? Math.floor(view.sampledSince / 1000) : maxTime - 15 * 60, maxTime };
  }

  return { minTime: maxTime - rangeSeconds[range], maxTime };
};

const MetricChart = ({
  metric,
  dimension,
  bounds,
}: {
  metric: MetricView;
  dimension?: DimensionView;
  bounds: { minTime: number; maxTime: number };
}) => {
  const entry = catalogEntry(metric.id);
  const series = dimension
    ? dimension.series.map(({ label, points }, index) => ({
        id: `${metric.id}-${dimension.dimension}-${label}`,
        label,
        borderColor: label === "other" ? "#8d99a6" : palette[index % palette.length],
        fill: false,
        data: toChartData(points),
      }))
    : [
        {
          id: `${metric.id}-total`,
          label: entry.title,
          borderColor: palette[0],
          data: toChartData(metric.total ?? []),
        },
      ];
  const title = dimension ? `${entry.title} by ${dimensionTitles[dimension.dimension]}` : entry.title;

  return (
    <div
      className={styles.chart}
      data-testid={`control-plane-chart-${metric.id}${dimension ? `-${dimension.dimension}` : ""}`}
    >
      <div className={styles.chartTitle} title={entry.help}>
        <span>{title}</span>
        {metric.latest !== undefined && <span className={styles.muted}>{formatMetric(metric.id, metric.latest)}</span>}
        {metric.severity && <span className={styles[metric.severity]}>●</span>}
      </div>
      <div className={styles.chartBody}>
        {series.every(({ data }) => data.length === 0) ? (
          <p className={styles.muted}>Nothing measured yet: no values since sampling started.</p>
        ) : (
          <BarChart
            name={title}
            lines
            data={{ datasets: series }}
            options={chartOptions(metric.id)}
            showLegend={series.length > 1}
            minTime={bounds.minTime}
            maxTime={bounds.maxTime}
          />
        )}
      </div>
      {(metric.replicaNote || (dimension && dimension.hidden > 0) || entry.standIn) && (
        <p className={styles.muted}>
          {[
            entry.standIn ? "stand-in" : undefined,
            metric.replicaNote,
            dimension && dimension.hidden > 0 ? `${dimension.hidden} more not shown` : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </div>
  );
};

const Checks = ({ metric }: { metric: MetricView }) => {
  const [expanded, setExpanded] = useState(false);
  const entry = catalogEntry(metric.id);
  const checks: readonly StatusCheck[] = [...(metric.checks ?? [])].sort(
    (left, right) => Number(left.ok) - Number(right.ok),
  );
  const failing = checks.filter(({ ok }) => !ok).length;
  const collapsible = metric.id !== "health.leases" && failing === 0;

  return (
    <div className={styles.checks} data-testid={`control-plane-checks-${metric.id}`}>
      <div className={styles.chartTitle} title={entry.help}>
        <span>{entry.title}</span>
        {collapsible && (
          <button type="button" className={styles.linkButton} onClick={() => setExpanded(!expanded)}>
            {`all ${checks.length} passing`}
          </button>
        )}
        {failing > 0 && <span className={styles.critical}>{`${failing} failing`}</span>}
      </div>
      {(!collapsible || expanded) && (
        <ul>
          {checks.map((check) => (
            <li key={check.name} className={check.ok ? undefined : styles.critical}>
              <Icon material={check.ok ? "check" : "close"} small />
              <span>{check.name}</span>
              {check.message && <span className={styles.muted}>{check.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const reasonKey = (unavailable: Unavailable) => `${unavailable.reason}\n${unavailable.message}`;

/**
 * The reasons that more than one section gives, such as credentials a cloud source lacks: said
 * once, at the top, with what fixes them; the sections only point to them.
 */
export const sharedReasons = (view: ControlPlaneView): Unavailable[] => {
  const sections = new Map<string, { unavailable: Unavailable; components: Set<ControlPlaneComponent> }>();

  for (const metric of view.metrics) {
    if (!metric.unavailable || metric.unavailable.reason === "sampling") continue;

    const key = reasonKey(metric.unavailable);
    const known = sections.get(key) ?? { unavailable: metric.unavailable, components: new Set() };

    known.components.add(catalogEntry(metric.id).component);
    sections.set(key, known);
  }

  return [...sections.values()].filter(({ components }) => components.size > 1).map(({ unavailable }) => unavailable);
};

const SharedReasons = ({ reasons }: { reasons: readonly Unavailable[] }) => (
  <>
    {reasons.map((unavailable) => (
      <div
        key={reasonKey(unavailable)}
        className={styles.unavailable}
        data-testid={`control-plane-shared-${unavailable.reason}`}
      >
        <p>
          <strong>{reasonTitles[unavailable.reason]}:</strong> {unavailable.message} {retryText(unavailable.retryAt)}
        </p>
        {unavailable.fix && <Fix fix={unavailable.fix} />}
      </div>
    ))}
  </>
);

/** Unavailable metrics of a section, one line per reason and message; a reason said at the top is only pointed to. */
const UnavailableGroups = ({
  metrics,
  provider,
  shared,
}: {
  metrics: readonly MetricView[];
  provider: ProviderInfo;
  shared: ReadonlySet<string>;
}) => {
  const groups = new Map<string, { unavailable: Unavailable; ids: CatalogId[] }>();

  for (const metric of metrics) {
    if (!metric.unavailable) continue;

    const key = reasonKey(metric.unavailable);
    const group = groups.get(key);

    if (group) group.ids.push(metric.id);
    else groups.set(key, { unavailable: metric.unavailable, ids: [metric.id] });
  }

  const shown = [...groups.values()];
  // The provider's documentation is linked once, under the last line it explains.
  const lastNotExposed = shown.map(({ unavailable }) => unavailable.reason).lastIndexOf("not-exposed");

  return (
    <>
      {shown.map(({ unavailable, ids }, index) => (
        <div
          key={`${unavailable.reason}-${ids[0]}`}
          className={styles.unavailable}
          data-testid={`control-plane-unavailable-${unavailable.reason}`}
        >
          {ids.map((id) => (
            <span key={id} id={metricAnchor(id)} />
          ))}
          <p>
            <strong>{reasonTitles[unavailable.reason]}:</strong> {ids.map((id) => catalogEntry(id).title).join(", ")} —{" "}
            {shared.has(reasonKey(unavailable))
              ? "see above."
              : unavailable.reason === "sampling"
                ? "Waiting for a second sample."
                : unavailable.message}{" "}
            {!shared.has(reasonKey(unavailable)) && retryText(unavailable.retryAt)}
          </p>
          {unavailable.fix && !shared.has(reasonKey(unavailable)) && <Fix fix={unavailable.fix} />}
          {index === lastNotExposed && !shared.has(reasonKey(unavailable)) && provider.docs.length > 0 && (
            <p className={styles.muted}>
              {provider.docs.map(({ title, url }, index) => (
                <React.Fragment key={url}>
                  {index > 0 && " · "}
                  <a href={url} target="_blank" rel="noreferrer">
                    {title}
                  </a>
                </React.Fragment>
              ))}
            </p>
          )}
        </div>
      ))}
    </>
  );
};

const Webhooks = ({ view }: { view: ControlPlaneView }) => {
  if (!view.webhooks) return null;

  if (view.webhooks.length === 0) {
    return <p className={styles.muted}>No admission webhooks are configured.</p>;
  }

  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} data-testid="control-plane-webhooks">
        <thead>
          <tr>
            <th>Configuration</th>
            <th>Webhook</th>
            <th>Type</th>
            <th>Failure policy</th>
            <th>Timeout</th>
            <th>Side effects</th>
          </tr>
        </thead>
        <tbody>
          {view.webhooks.map((webhook) => (
            <tr key={`${webhook.configuration}/${webhook.name}/${webhook.type}`}>
              <td>{webhook.configuration}</td>
              <td>{webhook.name}</td>
              <td>{webhook.type}</td>
              <td className={webhook.failurePolicy === "Fail" ? styles.warning : undefined}>{webhook.failurePolicy}</td>
              <td>{`${webhook.timeoutSeconds} s`}</td>
              <td>{webhook.sideEffects ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(view.webhooksHidden ?? 0) > 0 && <p className={styles.muted}>{`${view.webhooksHidden} more`}</p>}
    </div>
  );
};

const Section = ({
  component,
  view,
  bounds,
  shared,
}: {
  component: ControlPlaneComponent;
  view: ControlPlaneView;
  bounds: { minTime: number; maxTime: number };
  shared: ReadonlySet<string>;
}) => {
  const metrics = catalogOfComponent(component).map(({ id }) => metricOf(view, id) ?? { id });
  const supplied = metrics.filter((metric) => metric.source && !metric.unavailable);
  const pending = metrics.filter((metric) => !metric.source && !metric.unavailable);

  return (
    <section
      className={styles.section}
      id={`control-plane-${component}`}
      data-testid={`control-plane-section-${component}`}
    >
      <h3>{componentTitles[component]}</h3>
      <div className={styles.charts}>
        {supplied.map((metric) => {
          if (catalogEntry(metric.id).kind === "status") {
            return metric.checks ? (
              <div key={metric.id} id={metricAnchor(metric.id)}>
                <Checks metric={metric} />
              </div>
            ) : null;
          }

          const dimensions = metric.byDimension ?? [];

          return (
            <React.Fragment key={metric.id}>
              <span id={metricAnchor(metric.id)} className={styles.anchor} />
              {dimensions.length > 0 ? (
                dimensions.map((dimension) => (
                  <MetricChart key={dimension.dimension} metric={metric} dimension={dimension} bounds={bounds} />
                ))
              ) : (
                <MetricChart metric={metric} bounds={bounds} />
              )}
            </React.Fragment>
          );
        })}
      </div>
      {component === "webhooks" && <Webhooks view={view} />}
      <UnavailableGroups metrics={metrics} provider={view.provider} shared={shared} />
      {pending.length > 0 && (
        <p className={styles.muted}>
          {`Waiting for the first sample: ${pending.map(({ id }) => catalogEntry(id).title.toLowerCase()).join(", ")}`}
        </p>
      )}
    </section>
  );
};

const NonInjectedControlPlanePage = observer((dependencies: Dependencies) => {
  const range = dependencies.range.get();
  const view = useControlPlaneView(dependencies, range);
  const setRange = (next: ControlPlaneRange) => dependencies.range.set(next);
  const shared = view ? sharedReasons(view) : [];
  const sharedKeys = new Set(shared.map(reasonKey));

  return (
    <TabLayout scrollable>
      <div className={styles.page} data-testid="control-plane-page">
        {view === undefined && <Spinner center />}
        {view === null && <p className={styles.muted}>The cluster is not connected.</p>}
        {view && (
          <>
            <Header
              view={view}
              range={range}
              onRange={setRange}
              onAskAi={() => void dependencies.openAiChat(undefined, askAiMessage)}
            />
            <SharedReasons reasons={shared} />
            <HealthSummary view={view} />
            {controlPlaneComponents.map((component) => (
              <Section
                key={component}
                component={component}
                view={view}
                bounds={timeBounds(view, range)}
                shared={sharedKeys}
              />
            ))}
          </>
        )}
      </div>
    </TabLayout>
  );
});

export const ControlPlanePage = withInjectables<Dependencies>(NonInjectedControlPlanePage, {
  getProps: (di) => ({
    requestFromChannel: di.inject(requestFromChannelInjectionToken) as RequestFromChannel,
    sendMessageToChannel: di.inject(sendMessageToChannelInjectionToken) as SendMessageToChannel,
    clusterId: di.inject(hostedClusterIdInjectable),
    range: di.inject(controlPlaneRangeInjectable),
    openAiChat: di.inject(openAiChatInjectable),
    frameActivity: di.inject(frameActivityInjectable),
    status: di.inject(controlPlaneStatusInjectable),
  }),
});
