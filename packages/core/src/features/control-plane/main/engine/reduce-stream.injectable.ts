/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { createWorkerReducer, reduceStreamInProcess } from "./reduce-stream";

import type { ReduceStream } from "./reduce-stream";

const workerIdleMs = 60_000;

/** Prometheus text is parsed in a worker thread, so a large `/metrics` never blocks the main process. */
const reduceStreamInjectable = getInjectable({
  id: "control-plane-reduce-stream",
  instantiate: (di): ReduceStream => {
    const logger = di.inject(loggerInjectionToken);
    let reducer: Promise<ReduceStream> | undefined;

    const load = async (): Promise<ReduceStream> => {
      try {
        // Imported when first needed: only the bundler knows `?nodeWorker`.
        const { default: createWorker } = await import("./prometheus-worker?nodeWorker");

        return createWorkerReducer(() => createWorker(), workerIdleMs);
      } catch (error) {
        logger.warn("[CONTROL-PLANE]: no worker thread for parsing metrics; parsing in the main thread", error);

        return reduceStreamInProcess;
      }
    };

    return async (specs, body, options) => {
      reducer ??= load();

      return (await reducer)(specs, body, options);
    };
  },
});

export default reduceStreamInjectable;
