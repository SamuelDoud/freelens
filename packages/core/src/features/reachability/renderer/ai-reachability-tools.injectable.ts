/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { protocolOf } from "../common/compiled";
import { parseEndpointText } from "../common/endpoint-text";
import { describeAnswer, runCheck } from "./check";
import reachabilitySourceInjectable from "./reachability-source.injectable";

import type { AiReachabilityTools } from "../../ai-chat/renderer/tool-executor";

/** How long the policies stay watched after a question, for the questions that follow it. */
const keepFor = 60_000;

const endpointHelp = '"namespace/pod", "namespace:app=web", "namespace" or an address such as "10.0.0.0/8"';

/** Reachability as the AI chat's `network_reachability` tool reads it. Nothing here changes the cluster. */
const aiReachabilityToolsInjectable = getInjectable({
  id: "ai-reachability-tools",
  instantiate: (di): AiReachabilityTools => {
    const source = di.inject(reachabilitySourceInjectable);

    return {
      check: async ({ from, to, port, protocol }) => {
        const fromSpec = parseEndpointText(from);
        const toSpec = parseEndpointText(to);
        const wanted = protocolOf(protocol);

        if (!fromSpec) return `"${from}" is not an end Freelens can read: use ${endpointHelp}.`;
        if (!toSpec) return `"${to}" is not an end Freelens can read: use ${endpointHelp}.`;
        if (!wanted) return `"${protocol}" is not a protocol NetworkPolicy knows: use TCP, UDP or SCTP.`;

        const close = source.open();

        try {
          await source.whenLoaded(30_000);

          const answer = await runCheck(source, { from: fromSpec, to: toSpec, protocol: wanted, port });

          return describeAnswer(answer, source.status.get());
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        } finally {
          setTimeout(close, keepFor);
        }
      },
    };
  },
});

export default aiReachabilityToolsInjectable;
