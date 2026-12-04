/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { Agent, fetch } from "undici";
import { freelensServerApiPath } from "../common/marker";

import type { FreelensServerMarker } from "../common/marker";

const probeTimeoutMs = 5_000;

export type ProbeFreelensServer = (marker: FreelensServerMarker) => Promise<void>;

/**
 * Asks the server's health endpoint, which needs no credentials, whether it answers: over TLS
 * checked against the marker's CA bundle, or the system's when it has none.
 */
const probeFreelensServerInjectable = getInjectable({
  id: "probe-freelens-server",
  instantiate: (): ProbeFreelensServer => async (marker) => {
    const dispatcher = new Agent({ connect: marker.caBundle ? { ca: marker.caBundle } : {} });

    try {
      const response = await fetch(`${marker.url}${freelensServerApiPath}/healthz`, {
        dispatcher,
        signal: AbortSignal.timeout(probeTimeoutMs),
      });

      await response.body?.cancel();

      if (!response.ok) {
        throw new Error(`it answered ${response.status}`);
      }
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : "";

      throw new Error(`${error instanceof Error ? error.message : String(error)}${cause}`);
    } finally {
      void dispatcher.close();
    }
  },
  causesSideEffects: true,
});

export default probeFreelensServerInjectable;
