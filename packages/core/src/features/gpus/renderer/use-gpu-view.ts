/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { reaction } from "mobx";
import { useEffect, useRef, useState } from "react";
import { gpuViewChannel } from "../common/channels";

import type { RequestChannel } from "@freelensapp/messaging";

import type { FrameActivity } from "../../frame-activity/renderer/frame-activity.injectable";
import type { GpuIndex } from "../common/attribution";
import type { GpuExporterTarget, GpuRange, GpuScope, GpuView, GpuViewRequest } from "../common/view";

export type RequestFromChannel = <Request, Response>(
  channel: RequestChannel<Request, Response>,
  request: Request,
) => Promise<Response>;

export interface GpuViewDependencies {
  readonly requestFromChannel: RequestFromChannel;
  readonly clusterId: string | undefined;
  readonly frameActivity: FrameActivity;
}

export interface GpuViewWanted {
  readonly range: GpuRange;
  /** The GPU nodes whose GPUs are shown. */
  readonly nodes: readonly string[];
  readonly scope?: GpuScope;
  readonly preferExporters?: boolean;
  /** Whether to sweep other nodes' exporters for the fleet's tiles when there is no Prometheus. */
  readonly sweep?: boolean;
}

/** Exporters read besides the nodes in view, a different few at each poll, when there is no Prometheus. */
export const sweepPerPoll = 5;

/** A source still waiting for its first answer is asked again this soon. */
const pendingPollSeconds = 2;

export const requestOf = (
  clusterId: string,
  index: GpuIndex,
  wanted: GpuViewWanted,
  sweepFrom: number,
  sweepWanted: boolean,
): GpuViewRequest => {
  const exporters = wanted.nodes.flatMap((node) => {
    const target = index.exporters.get(node);

    return target ? [target] : [];
  });
  const inView = new Set(wanted.nodes);
  const others = sweepWanted ? [...index.exporters.values()].filter(({ node }) => !inView.has(node)) : [];
  const sweep: GpuExporterTarget[] = [];

  for (let offset = 0; offset < Math.min(sweepPerPoll, others.length); offset++) {
    sweep.push(others[(sweepFrom + offset) % others.length]);
  }

  return {
    clusterId,
    range: wanted.range,
    nodes: wanted.nodes.flatMap((node) => {
      const target = index.exporters.get(node);

      return target ? [node, target.pod] : [node];
    }),
    exporters,
    ...(sweep.length > 0 ? { sweep } : {}),
    ...(wanted.scope ? { scope: wanted.scope } : {}),
    ...(wanted.preferExporters ? { preferExporters: true } : {}),
    gpuNodes: index.nodes.size,
  };
};

/**
 * Polls the GPU view while the frame is active (the window shown, and this cluster's frame the one
 * in it), at the interval the answer gives. Main reads only when asked, so a hidden or closed view
 * costs nothing. `wanted` is read at each poll, so that paging changes the next request.
 */
export const useGpuView = (
  { requestFromChannel, clusterId, frameActivity }: GpuViewDependencies,
  index: () => GpuIndex,
  wanted: () => GpuViewWanted | undefined,
  key: string,
): GpuView | null | undefined => {
  const [view, setView] = useState<GpuView | null | undefined>(undefined);
  const latest = useRef({ index, wanted });

  latest.current = { index, wanted };

  useEffect(() => {
    if (!clusterId) {
      setView(null);

      return;
    }

    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sweepFrom = 0;
    let last: GpuView | undefined;

    const poll = async () => {
      clearTimeout(timer);
      timer = undefined;

      if (stopped || inFlight || !frameActivity.get()) return;

      const want = latest.current.wanted();

      if (!want) {
        timer = setTimeout(() => void poll(), pendingPollSeconds * 1000);

        return;
      }

      inFlight = true;

      try {
        const sweepWanted = Boolean(want.sweep) && last?.liveSource !== "prometheus";
        const request = requestOf(clusterId, latest.current.index(), want, sweepFrom, sweepWanted);

        sweepFrom += request.sweep?.length ?? 0;
        last = (await requestFromChannel(gpuViewChannel, request)) ?? undefined;

        if (!stopped) setView(last ?? null);
      } catch {
        // The next poll tries again.
      } finally {
        inFlight = false;
      }

      if (!stopped && frameActivity.get()) {
        const pending = last?.sources.some(({ state }) => state === "pending");

        timer = setTimeout(() => void poll(), (pending ? pendingPollSeconds : (last?.intervalSeconds ?? 15)) * 1000);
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
        }
      },
      { fireImmediately: true },
    );

    return () => {
      stopped = true;
      clearTimeout(timer);
      stopReaction();
    };
  }, [clusterId, key]);

  return view;
};
