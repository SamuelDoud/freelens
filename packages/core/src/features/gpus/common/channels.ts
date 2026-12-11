/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { GpuSignals, GpuSignalsRequest, GpuView, GpuViewRequest } from "./view";

/**
 * The GPUs page's poll, and a GPU section's: each request reads what is due and answers from what
 * was read, so sampling happens only while something visible asks.
 */
export const gpuViewChannel = getRequestChannel<GpuViewRequest, GpuView | undefined>("gpus:view");

/** For the checks: the GPUs with something to report, read at most every five minutes. */
export const gpuSignalsChannel = getRequestChannel<GpuSignalsRequest, GpuSignals | undefined>("gpus:signals");

/** The cluster frame says whether its cluster has GPUs: the AI tool is offered only on those clusters. */
export const gpuPresenceChannel = getMessageChannel<{ readonly clusterId: string; readonly gpuNodes: number }>(
  "gpus:presence",
);
