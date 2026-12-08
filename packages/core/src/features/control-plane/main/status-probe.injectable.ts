/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import lensFetchInjectable from "../../../main/fetch/lens-fetch.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { notPublishedOf } from "../common/provider";
import controlPlaneMonitorsInjectable, { clusterFetchFor } from "./control-plane-monitors.injectable";
import detectControlPlaneProviderInjectable from "./detect-provider.injectable";
import { latestOf, statusFrom } from "./status";

import type { ProviderSelection } from "../common/detection";
import type { ControlPlaneStatus } from "../common/summary";

/** One `GET /readyz` per cluster at most this often, whoever asks. */
export const probeIntervalMs = 5 * 60_000;

const probeTimeoutMs = 10_000;

interface ProbeEntry {
  at: number;
  readyz?: ControlPlaneStatus["readyz"];
  selection?: ProviderSelection;
  running?: Promise<void>;
}

export type ControlPlaneStatusProbe = (clusterId: string) => Promise<ControlPlaneStatus | undefined>;

/**
 * The background probe of the sidebar's dot and the overview's strip: the status code of one
 * `GET /readyz` every five minutes, no `/metrics`, no cloud. It runs only when asked, so a cluster
 * whose window is closed is not probed at all.
 */
const controlPlaneStatusProbeInjectable = getInjectable({
  id: "control-plane-status-probe",
  instantiate: (di): ControlPlaneStatusProbe => {
    const getClusterById = di.inject(getClusterByIdInjectable);
    const lensFetch = di.inject(lensFetchInjectable);
    const detect = di.inject(detectControlPlaneProviderInjectable);
    const monitors = di.inject(controlPlaneMonitorsInjectable);
    const entries = new Map<string, ProbeEntry>();

    const probe = async (clusterId: string, entry: ProbeEntry) => {
      const cluster = getClusterById(clusterId);

      if (!cluster) return;

      entry.selection = await detect(cluster).catch(() => entry.selection);

      try {
        const response = await clusterFetchFor(lensFetch, clusterId)("/readyz", { timeoutMs: probeTimeoutMs });

        await response.body?.cancel().catch(() => {});
        entry.readyz = { ok: response.ok, statusCode: response.status, checkedAt: Date.now() };
      } catch (error) {
        entry.readyz = { ok: false, checkedAt: Date.now(), error: String(error) };
      }
    };

    return async (clusterId) => {
      const cluster = getClusterById(clusterId);

      if (!cluster || cluster.disconnected.get()) {
        entries.delete(clusterId);

        return undefined;
      }

      let entry = entries.get(clusterId);

      if (!entry) {
        entry = { at: Number.NEGATIVE_INFINITY };
        entries.set(clusterId, entry);
      }

      if (!entry.running && Date.now() - entry.at >= probeIntervalMs) {
        const current = entry;

        current.at = Date.now();
        current.running = probe(clusterId, current).finally(() => {
          current.running = undefined;
        });
      }

      await entry.running;

      const monitor = monitors.existing(clusterId);
      const selection = monitor?.selection ?? entry.selection;

      if (!selection) {
        return undefined;
      }

      const { provider } = selection;

      return {
        provider: {
          id: provider.id,
          name: provider.name,
          badge: provider.badge,
          ...(provider.preview ? { preview: true } : {}),
          notPublished: notPublishedOf(provider),
        },
        status: statusFrom(entry.readyz, monitor),
        ...(entry.readyz ? { readyz: entry.readyz } : {}),
        ...(monitor ? { latest: latestOf(monitor) } : {}),
      };
    };
  },
});

export default controlPlaneStatusProbeInjectable;
