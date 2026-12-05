/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { backendsOfRule, describeRouteAnswer } from "../common/describe-route-answer";
import { routeFor } from "../common/route-for";
import { resolveAttachments } from "../common/topology";
import trafficMapSourceInjectable from "./traffic-map-source.injectable";

import type { AiTrafficMapTools } from "../../ai-chat/renderer/tool-executor";

/** How long the lists stay watched after a question, for the questions that follow it. */
const keepFor = 60_000;

/** The traffic map as the AI chat's `gateway_route_for` tool reads it. Nothing here changes the cluster. */
const aiTrafficMapToolsInjectable = getInjectable({
  id: "ai-traffic-map-tools",
  instantiate: (di): AiTrafficMapTools => {
    const source = di.inject(trafficMapSourceInjectable);

    return {
      routeFor: async (request) => {
        const close = source.open();

        try {
          await source.whenLoaded(30_000);

          if (source.status.get().kinds.length === 0) {
            return "The cluster does not serve the Gateway API (gateway.networking.k8s.io), so no HTTPRoute serves anything.";
          }

          const inputs = source.inputs();
          const answer = routeFor(inputs, resolveAttachments(inputs), request);
          const backends = answer.entries.flatMap((entry) =>
            entry.winner
              ? backendsOfRule(entry.winner.route, entry.winner.ruleIndex, inputs.referenceGrants, () => ({
                  state: "missing",
                }))
                  .filter((backend) => backend.kind === "Service")
                  .map((backend) => `${backend.namespace}/${backend.name}`)
              : [],
          );

          await source.whenServicesRead(backends, 10_000);

          return describeRouteAnswer(answer, inputs.referenceGrants, source.inputs().service);
        } finally {
          setTimeout(close, keepFor);
        }
      },
    };
  },
});

export default aiTrafficMapToolsInjectable;
