/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { controlPlaneComponents } from "../common/catalog";
import { controlPlaneHealthChannel } from "../common/channels";
import { formatHealthReport } from "../common/health-text";
import { healthWindows } from "../common/summary";
import controlPlaneRangeInjectable from "./control-plane-range.injectable";

import type { AiControlPlaneTools } from "../../ai-chat/renderer/tool-executor";
import type { ControlPlaneComponent } from "../common/catalog";
import type { HealthWindow } from "../common/summary";

/** The Control plane view as the AI chat's tools read it. Nothing here changes the cluster or starts polling. */
const aiControlPlaneToolsInjectable = getInjectable({
  id: "ai-control-plane-tools",
  instantiate: (di): AiControlPlaneTools => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const clusterId = di.inject(hostedClusterIdInjectable);
    const range = di.inject(controlPlaneRangeInjectable);

    return {
      range: () => range.get(),
      health: async (window, component) => {
        if (!(healthWindows as readonly string[]).includes(window)) {
          return `There is no window "${window}": use one of ${healthWindows.join(", ")}.`;
        }

        if (component !== undefined && !(controlPlaneComponents as readonly string[]).includes(component)) {
          return `There is no component "${component}": use one of ${controlPlaneComponents.join(", ")}.`;
        }

        if (!clusterId) {
          return "There is no cluster in this window.";
        }

        const report = await requestFromChannel(controlPlaneHealthChannel, {
          clusterId,
          window: window as HealthWindow,
          ...(component ? { component: component as ControlPlaneComponent } : {}),
        });

        return report ? formatHealthReport(report) : "The cluster is not connected.";
      },
    };
  },
});

export default aiControlPlaneToolsInjectable;
