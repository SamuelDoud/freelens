/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { DrawerItem } from "../../../renderer/components/drawer";
import { DrawerTitle } from "../../../renderer/components/drawer/drawer-title";
import toggleKubeDetailsPaneInjectable from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import frameActivityInjectable from "../../frame-activity/renderer/frame-activity.injectable";
import { nodeOfReading, podsOfReading, readingsOfNode } from "../common/attribution";
import navigateToGpusInjectable from "../common/navigate-to-gpus.injectable";
import { podGpuRequests, requestsText } from "../common/resources";
import { boundsOf, ChartBox, GpuTable, liveCharts, SourceChips, setupNotes } from "./gpu-components";
import gpuInventoryInjectable from "./gpu-inventory.injectable";
import styles from "./gpus.module.scss";
import { useGpuView } from "./use-gpu-view";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ToggleKubeDetailsPane } from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import type { GpuPod } from "../common/attribution";
import type { GpuInventory } from "./gpu-inventory.injectable";
import type { GpuViewDependencies } from "./use-gpu-view";

interface Dependencies extends GpuViewDependencies {
  readonly inventory: GpuInventory;
  readonly toggleDetails: ToggleKubeDetailsPane;
  readonly openGpus: () => void;
}

export interface GpuDetailsProps {
  readonly object: KubeObject;
}

/**
 * The GPU section of a node's or a pod's details: its GPUs now, and how they went over the last
 * hour (from Prometheus) or since the details opened (from the exporter). It reads only that node.
 */
const NonInjectedGpuDetails = observer((props: Dependencies & GpuDetailsProps) => {
  const { object, inventory, toggleDetails, openGpus } = props;
  const isPod = object.kind === "Pod";
  const index = inventory.index.get();
  const node = isPod
    ? ((object as unknown as { spec?: { nodeName?: string } }).spec?.nodeName ?? undefined)
    : object.getName();
  const pod: GpuPod | undefined = isPod
    ? (index.podsByNode.get(node ?? "") ?? []).find(
        (each) => each.name === object.getName() && each.namespace === object.getNs(),
      )
    : undefined;
  const [history, setHistory] = useState(false);
  const view = useGpuView(
    props,
    () => inventory.index.get(),
    () =>
      node && index.nodes.has(node)
        ? {
            range: history ? "1h" : "live",
            nodes: [node],
            scope: isPod ? { pod: { namespace: object.getNs() ?? "", name: object.getName() } } : { node },
          }
        : undefined,
    JSON.stringify([object.getId(), node, history]),
  );

  const fromPrometheus = view?.liveSource === "prometheus";

  useEffect(() => {
    if (fromPrometheus) setHistory(true);
  }, [fromPrometheus]);

  const readings = view && node ? readingsOfNode(index, node, view.readings) : [];
  const shown = pod
    ? readings.filter((reading) => podsOfReading(index, nodeOfReading(index, reading), reading).includes(pod))
    : readings;
  const notes = node ? setupNotes(view ?? undefined, index, [node]).filter(({ id }) => id !== "unmapped") : [];
  const requests = isPod ? podGpuRequests(object as never) : undefined;
  const openPod = (each: GpuPod) => {
    const selfLink = (each.pod as unknown as { selfLink?: string }).selfLink;

    if (selfLink) toggleDetails(selfLink);
  };
  const charts = view && (history ? view.charts : liveCharts(view, shown));

  return (
    <div className={styles.detailSection} data-testid="gpus-details">
      <DrawerTitle>GPUs</DrawerTitle>
      {requests && <DrawerItem name="Requests">{requestsText(requests)}</DrawerItem>}
      {!node && <p className={styles.muted}>Not on a node yet.</p>}
      {view && <SourceChips view={view} />}
      {notes.map((note) => (
        <p key={note.id} className={styles.muted}>
          {note.text}
        </p>
      ))}
      {node && view && shown.length > 0 && <GpuTable readings={shown} index={index} node={node} onOpenPod={openPod} />}
      {node && view && shown.length === 0 && (
        <p className={styles.muted}>
          {pod && readings.length > 0
            ? "The exporter does not say which of the node's GPUs this pod uses."
            : view.liveSource
              ? "No values for these GPUs yet."
              : "No source has GPU metrics for this node."}
        </p>
      )}
      {charts && charts.some(({ series }) => series.length > 0) && (
        <div className={styles.charts}>
          {charts.map((chart) => (
            <ChartBox key={chart.id} chart={chart} bounds={boundsOf(history ? "1h" : "live")} small />
          ))}
        </div>
      )}
      <div>
        <button type="button" className={styles.inlineLink} onClick={openGpus} data-testid="gpus-details-open">
          Open in GPUs
        </button>
      </div>
    </div>
  );
});

export const GpuDetails = withInjectables<Dependencies, GpuDetailsProps>(NonInjectedGpuDetails, {
  getProps: (di, props) => ({
    ...props,
    requestFromChannel: di.inject(requestFromChannelInjectionToken),
    clusterId: di.inject(hostedClusterIdInjectable),
    frameActivity: di.inject(frameActivityInjectable),
    inventory: di.inject(gpuInventoryInjectable),
    toggleDetails: di.inject(toggleKubeDetailsPaneInjectable),
    openGpus: di.inject(navigateToGpusInjectable),
  }),
});
