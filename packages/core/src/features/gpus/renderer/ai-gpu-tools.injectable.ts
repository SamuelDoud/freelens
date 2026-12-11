/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { builtinCheckById } from "../../cluster-checks/common/all-checks";
import checkResultsInjectable from "../../cluster-checks/renderer/check-results.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { gpuSignalsChannel, gpuViewChannel } from "../common/channels";
import { formatGpuHealth } from "../common/health-text";
import gpuInventoryInjectable from "./gpu-inventory.injectable";
import { gpuIdleSettingsOf } from "./gpu-signals.injectable";
import { requestOf } from "./use-gpu-view";

import type { AiGpuTools } from "../../ai-chat/renderer/tool-executor";

/** The nodes `gpu_health` reads values of: the ones in scope, the worst first, at most this many. */
const maxNodes = 10;

/**
 * `gpu_health` as the AI chat reads it. It asks main for the GPUs of the nodes in scope, which
 * answers from what a page read in the last interval or reads them once; it starts no polling.
 */
const aiGpuToolsInjectable = getInjectable({
  id: "ai-gpu-tools",
  instantiate: (di): AiGpuTools => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const clusterId = di.inject(hostedClusterIdInjectable);
    const inventory = di.inject(gpuInventoryInjectable);
    const checkResults = di.inject(checkResultsInjectable);
    const preferences = di.inject(userPreferencesStateInjectable);

    return {
      health: async (scope) => {
        if (!clusterId) return "There is no cluster in this window.";

        const index = inventory.index.get();

        if (index.nodes.size === 0) return "This cluster has no node with GPUs.";

        const findings = checkResults.visible
          .get()
          .filter(({ checkId }) => checkId.startsWith("gpu-"))
          .map((finding) => ({ ...finding, title: builtinCheckById.get(finding.checkId)?.title ?? finding.checkId }));
        const flagged = new Set(findings.flatMap(({ kind, name }) => (kind === "Node" ? [name] : [])));
        const podNodes = [...index.podsByNode.values()]
          .flat()
          .filter(
            ({ namespace, name }) =>
              (!scope.namespace || namespace === scope.namespace) && (!scope.pod || name === scope.pod),
          )
          .flatMap(({ node }) => (node ? [node] : []));
        const candidates = scope.node
          ? [scope.node]
          : scope.namespace || scope.pod
            ? [...new Set(podNodes)]
            : [...index.nodes.keys()].toSorted((left, right) => Number(flagged.has(right)) - Number(flagged.has(left)));
        const nodes = candidates.filter((node) => index.nodes.has(node)).slice(0, maxNodes);
        const [view, signals] = await Promise.all([
          requestFromChannel(gpuViewChannel, requestOf(clusterId, index, { range: "live", nodes }, 0, false)).catch(
            () => undefined,
          ),
          requestFromChannel(gpuSignalsChannel, { clusterId, idle: gpuIdleSettingsOf(preferences) }).catch(
            () => undefined,
          ),
        ]);

        return formatGpuHealth({
          index,
          scope,
          ...(view ? { view } : {}),
          ...(signals ? { signals } : {}),
          findings,
          podsLoaded: inventory.podsLoaded.get(),
        });
      },
    };
  },
});

export default aiGpuToolsInjectable;
