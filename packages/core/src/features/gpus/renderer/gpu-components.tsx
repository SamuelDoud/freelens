/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { useState } from "react";
import { BarChart } from "../../../renderer/components/chart";
import { nodeOfReading, podsOfReading } from "../common/attribution";
import {
  busyPercent,
  fbTotalOf,
  formatGpuMetric,
  formatGpuValue,
  gpuCatalogEntry,
  throttleReasonsOf,
} from "../common/catalog";
import { exporterOfVendor } from "../common/exporters";
import { gpuVendorNames } from "../common/resources";
import { gpuReasonTitles, gpuSourceTitles } from "../common/view";
import { xidText } from "../common/xid";
import styles from "./gpus.module.scss";

import type { ChartOptions } from "chart.js";

import type { GpuIndex, GpuPod } from "../common/attribution";
import type { GpuMetricId, GpuUnit } from "../common/catalog";
import type { GpuReading } from "../common/readings";
import type { GpuChart, GpuFix, GpuPoint, GpuSourceState, GpuView } from "../common/view";

const palette = ["#3d90ce", "#46cd9e", "#ffc63d", "#cd465a", "#9a6bd8", "#e88a3c", "#4fc3d9", "#a3c94a"];

export const Fix = ({ fix }: { fix: GpuFix }) => {
  const [copied, setCopied] = useState(false);

  return (
    <div className={styles.fix}>
      {fix.note && <p className={styles.muted}>{fix.note}</p>}
      <pre data-testid="gpus-fix">{fix.text}</pre>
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

const chipText = (source: GpuSourceState) => {
  switch (source.state) {
    case "available":
      return source.nodesAsked !== undefined && source.nodesRead !== source.nodesAsked
        ? `${source.nodesRead} of ${source.nodesAsked}`
        : "✓";
    case "unavailable":
      return source.unavailable ? gpuReasonTitles[source.unavailable.reason].toLowerCase() : "unavailable";
    case "idle":
      return source.unavailable ? gpuReasonTitles[source.unavailable.reason].toLowerCase() : "not needed";
    default:
      return "…";
  }
};

const SourceDetail = ({ source }: { source: GpuSourceState }) => (
  <div className={styles.sourceDetail} data-testid={`gpus-source-detail-${source.id}`}>
    {source.lastSampleAt !== undefined && source.state === "available" && (
      <p>
        {`Read ${new Date(source.lastSampleAt).toLocaleTimeString()}`}
        {source.durationMs !== undefined && ` in ${source.durationMs} ms`}
        {source.bytes ? `, ${formatGpuValue("bytes", source.bytes)}` : ""}
        {source.nodesAsked !== undefined && `, ${source.nodesRead} of ${source.nodesAsked} exporters`}
        {source.intervalSeconds !== undefined && `, every ${source.intervalSeconds} s`}
      </p>
    )}
    {source.state === "pending" && <p>Waiting for the first read.</p>}
    {source.unavailable && (
      <>
        <p>
          {source.state !== "idle" && <strong>{`${gpuReasonTitles[source.unavailable.reason]}. `}</strong>}
          {source.unavailable.message}
          {source.unavailable.retryAt
            ? ` Tried again at ${new Date(source.unavailable.retryAt).toLocaleTimeString()}.`
            : ""}
        </p>
        {source.unavailable.fix && <Fix fix={source.unavailable.fix} />}
      </>
    )}
  </div>
);

/** One chip per source, each opening its state, or why not and the fix. */
export const SourceChips = ({ view }: { view: GpuView }) => {
  const [open, setOpen] = useState<string | undefined>();
  const selected = view.sources.find(({ id }) => id === open);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" data-testid="gpus-sources">
        <span className={styles.muted}>Sources</span>
        {view.sources.map((source) => (
          <button
            type="button"
            key={source.id}
            className={cssNames(styles.chip, styles[source.state], { [styles.active]: open === source.id })}
            onClick={() => setOpen(open === source.id ? undefined : source.id)}
            data-testid={`gpus-source-${source.id}`}
          >
            {`${gpuSourceTitles[source.id]} ${chipText(source)}`}
          </button>
        ))}
      </div>
      {selected && <SourceDetail source={selected} />}
    </>
  );
};

export const Meter = ({ fraction, title }: { fraction: number | undefined; title?: string }) =>
  fraction === undefined ? null : (
    <span className={styles.meter} title={title}>
      <span style={{ width: `${Math.max(0, Math.min(1, fraction)) * 100}%` }} />
    </span>
  );

/** One small bar per GPU: how busy each is, at a glance. */
export const Bars = ({ values }: { values: readonly (number | undefined)[] }) => (
  <span className={styles.bars}>
    {values.map((value, index) => (
      <span
        key={index}
        className={styles.bar}
        style={{ height: `${Math.max(1, Math.min(100, value ?? 0)) * 0.14}px`, opacity: value === undefined ? 0.3 : 1 }}
        title={value === undefined ? "no value" : formatGpuValue("percent", value)}
      />
    ))}
  </span>
);

export const metricText = (reading: GpuReading | undefined, id: GpuMetricId) => {
  const value = reading?.values[id];

  return value === undefined ? "–" : formatGpuMetric(id, value);
};

export const memoryText = (used: number | undefined, total: number | undefined) =>
  used === undefined
    ? "–"
    : total
      ? `${formatGpuValue("bytes", used)} of ${formatGpuValue("bytes", total)}`
      : formatGpuValue("bytes", used);

/** What is wrong with a GPU now, from its values: throttling, its last XID, memory errors. */
export const flagsOf = (reading: GpuReading): { text: string; severity: "warning" | "critical" }[] => {
  const { values } = reading;
  const flags: { text: string; severity: "warning" | "critical" }[] = [];

  for (const reason of throttleReasonsOf(values.throttleReasons)) flags.push({ text: reason, severity: "warning" });
  if ((values.xid ?? 0) > 0) flags.push({ text: xidText(values.xid!), severity: "critical" });
  if ((values.eccDbe ?? 0) > 0) flags.push({ text: `${values.eccDbe} uncorrectable ECC`, severity: "critical" });
  if ((values.rowRemapFailed ?? 0) > 0) flags.push({ text: "row remap failed", severity: "critical" });
  if ((values.retiredPending ?? 0) > 0) flags.push({ text: "reset pending", severity: "warning" });

  return flags;
};

export const gpuLabel = (reading: GpuReading) =>
  [
    reading.index !== undefined ? `GPU ${reading.index}` : "GPU",
    reading.mig ? `MIG ${reading.mig.profile ?? reading.mig.instance}` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

const sortReadings = (readings: readonly GpuReading[]) =>
  readings.toSorted(
    (left, right) =>
      (left.node ?? "").localeCompare(right.node ?? "") ||
      Number(left.index ?? 0) - Number(right.index ?? 0) ||
      Number(left.mig?.instance ?? -1) - Number(right.mig?.instance ?? -1),
  );

/** A row per GPU or MIG instance: how busy, its memory, heat, power, clocks, what is wrong and who uses it. */
export const GpuTable = ({
  readings,
  index,
  node,
  onOpenPod,
}: {
  readings: readonly GpuReading[];
  index: GpuIndex;
  node: string;
  onOpenPod: (pod: GpuPod) => void;
}) => (
  <div className={styles.tableWrap}>
    <table className={styles.table} data-testid="gpus-gpu-table">
      <thead>
        <tr>
          <th>GPU</th>
          <th>Busy</th>
          <th>Memory</th>
          <th>Temp</th>
          <th>Power</th>
          <th>Clocks</th>
          <th>State</th>
          <th>Pods</th>
        </tr>
      </thead>
      <tbody>
        {sortReadings(readings).map((reading) => {
          const busy = busyPercent(reading.values);
          const total = fbTotalOf(reading.values);
          const pods = podsOfReading(index, nodeOfReading(index, reading) ?? node, reading);
          const flags = flagsOf(reading);

          return (
            <tr key={reading.key} data-testid="gpus-gpu-row">
              <td title={[reading.model, reading.uuid].filter(Boolean).join("\n")}>{gpuLabel(reading)}</td>
              <td>
                <Meter fraction={busy === undefined ? undefined : busy / 100} />
                {busy === undefined ? "–" : formatGpuValue("percent", busy)}
              </td>
              <td>
                <Meter
                  fraction={reading.values.fbUsed !== undefined && total ? reading.values.fbUsed / total : undefined}
                />
                {memoryText(reading.values.fbUsed, total)}
              </td>
              <td>{metricText(reading, "temp")}</td>
              <td>
                {metricText(reading, "power")}
                {reading.values.powerLimit !== undefined &&
                  ` of ${formatGpuMetric("powerLimit", reading.values.powerLimit)}`}
              </td>
              <td>
                {reading.values.smClock !== undefined
                  ? `${metricText(reading, "smClock")} / ${metricText(reading, "memClock")}`
                  : "–"}
              </td>
              <td>
                {flags.length === 0
                  ? "–"
                  : flags.map((flag) => (
                      <span key={flag.text} className={cssNames(styles.flag, styles[flag.severity])}>
                        {flag.text}
                      </span>
                    ))}
              </td>
              <td>
                {pods.length === 0
                  ? "–"
                  : pods.map((pod) => (
                      <button
                        type="button"
                        key={`${pod.namespace}/${pod.name}`}
                        className={styles.inlineLink}
                        onClick={() => onOpenPod(pod)}
                      >
                        {`${pod.namespace}/${pod.name}`}
                      </button>
                    ))}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);

export const toChartData = (points: readonly GpuPoint[]) => points.map(([x, y]) => ({ x, y }));

export const chartOptions = (unit: GpuUnit): ChartOptions => {
  const format = (value: number | string) => formatGpuValue(unit, Number(value));

  return {
    layout: { padding: { left: 8 } },
    scales: { y: { min: 0, ...(unit === "percent" ? { max: 100 } : {}), ticks: { callback: format } } },
    plugins: {
      tooltip: {
        callbacks: { label: (context) => `${context.dataset.label ?? ""}: ${format(context.parsed.y ?? Number.NaN)}` },
      },
    },
  };
};

export const ChartBox = ({
  chart,
  bounds,
  small,
}: {
  chart: GpuChart;
  bounds: { minTime: number; maxTime: number };
  small?: boolean;
}) => (
  <div className={styles.chart} data-testid={`gpus-chart-${chart.id}`}>
    <span>{chart.title}</span>
    <div className={small ? styles.sparkBody : styles.chartBody}>
      {chart.series.every(({ points }) => points.length === 0) ? (
        <p className={styles.muted}>No values in this range.</p>
      ) : (
        <BarChart
          name={chart.title}
          lines
          data={{
            datasets: chart.series.map(({ label, points }, position) => ({
              id: `${chart.id}-${label}`,
              label,
              borderColor: palette[position % palette.length],
              fill: false,
              data: toChartData(points),
            })),
          }}
          options={chartOptions(chart.unit)}
          showLegend={chart.series.length > 1}
          minTime={bounds.minTime}
          maxTime={bounds.maxTime}
        />
      )}
    </div>
    {chart.hidden ? <p className={styles.muted}>{`${chart.hidden} more not shown`}</p> : null}
  </div>
);

const rangeSeconds = { live: 15 * 60, "1h": 3_600, "6h": 6 * 3_600, "24h": 24 * 3_600, "7d": 7 * 24 * 3_600 } as const;

export const boundsOf = (range: keyof typeof rangeSeconds) => {
  const maxTime = Math.round(Date.now() / 1000);

  return { minTime: maxTime - rangeSeconds[range], maxTime };
};

/** At most this many GPUs in one chart: a page of nodes holds many more. */
const maxChartSeries = 20;

/** The live charts of some GPUs, from what was read since the view opened; `withNode` names their nodes too. */
export const liveCharts = (view: GpuView, readings: readonly GpuReading[], withNode = false): GpuChart[] => {
  const series = (pick: "busy" | "fbUsed") => {
    const all = sortReadings(readings).flatMap((reading) => {
      const points = view.live[reading.key]?.[pick] ?? [];
      const label = withNode ? `${reading.node ?? "?"} ${gpuLabel(reading)}` : gpuLabel(reading);

      return points.length > 0 ? [{ label, points }] : [];
    });

    return {
      series: all.slice(0, maxChartSeries),
      ...(all.length > maxChartSeries ? { hidden: all.length - maxChartSeries } : {}),
    };
  };

  return [
    { id: "live-busy", title: "Utilisation", unit: "percent", ...series("busy") },
    { id: "live-memory", title: "Memory used", unit: "bytes", ...series("fbUsed") },
  ];
};

/**
 * What stands between the user and complete GPU data, each said once with what fixes it: no exporter,
 * no pod mapping, metrics the exporter does not collect, checks that need Prometheus.
 */
export const setupNotes = (
  view: GpuView | undefined,
  index: GpuIndex,
  readNodes: readonly string[],
): { readonly id: string; readonly text: string; readonly fix?: GpuFix }[] => {
  const notes: { id: string; text: string; fix?: GpuFix }[] = [];
  const nodes = [...index.nodes.values()];
  const unmapped = [...new Set(nodes.flatMap(({ vendors }) => vendors.filter((vendor) => !exporterOfVendor(vendor))))];
  const mappedNodes = nodes.filter(({ vendors }) => vendors.some((vendor) => exporterOfVendor(vendor)));
  const prometheus = view?.sources.find(({ id }) => id === "prometheus");

  if (unmapped.length > 0) {
    notes.push({
      id: "unmapped",
      text: `Metrics of ${unmapped.map((vendor) => gpuVendorNames[vendor]).join(" and ")} GPUs are not read yet: their allocation and the checks on objects are shown.`,
    });
  }

  if (mappedNodes.length > 0 && index.exporters.size === 0 && view?.liveSource !== "prometheus") {
    const exporter = exporterOfVendor(mappedNodes[0].vendors[0])!;

    notes.push({ id: "no-exporter", text: `No GPU metrics exporter runs on the GPU nodes. ${exporter.install}` });
  }

  if (view && view.liveSource !== "prometheus" && prometheus?.state === "unavailable") {
    notes.push({
      id: "needs-prometheus",
      text: "Idle GPUs, throttling and the time ranges need the cluster's Prometheus scraping the exporter; without it, Live values come from the exporters of the nodes in view.",
    });
  }

  const usedOnReadNodes = readNodes.some((node) => (index.podsByNode.get(node)?.length ?? 0) > 0);

  if (view?.podMapping === "absent" && usedOnReadNodes) {
    notes.push({
      id: "pod-mapping",
      text: "The exporter does not label GPUs with the pods that use them, so per-pod use is shown only where one pod holds every GPU of a node. The DCGM exporter does it when run with DCGM_EXPORTER_KUBERNETES=true and the kubelet's pod-resources socket mounted, which the GPU Operator does by default.",
    });
  }

  if (view?.liveSource) {
    const exporter = exporterOfVendor(mappedNodes[0]?.vendors[0] ?? "nvidia");
    const notCollected = (["eccDbe", "throttleReasons", "powerLimit"] as const).filter(
      (id) =>
        view.missing.includes(id) &&
        !(id === "throttleReasons" && !view.missing.includes("thermalThrottleSeconds")) &&
        !(id === "powerLimit" && view.readings.length === 0),
    );

    if (notCollected.length > 0 && view.readings.length > 0) {
      notes.push({
        id: "not-collected",
        text: `Not collected by the exporter: ${notCollected.map((id) => gpuCatalogEntry(id).title).join(", ")}. Their checks cannot find anything until it is.`,
        ...(exporter
          ? {
              fix: {
                text: notCollected
                  .map((id) => exporter.collectorLines[id])
                  .filter(Boolean)
                  .join("\n"),
                note: exporter.collectorNote,
              },
            }
          : {}),
      });
    }

    if (view.missing.includes("xid") && view.readings.length > 0) {
      notes.push({
        id: "xid",
        text: "No XID reported: the exporter publishes XID errors only once one has happened since it started.",
      });
    }
  }

  return notes;
};
