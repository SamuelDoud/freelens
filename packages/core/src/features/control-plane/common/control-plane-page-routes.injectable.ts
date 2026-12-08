/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { frontEndRouteInjectionToken } from "../../../common/front-end-routing/front-end-route-injection-token";
import controlPlaneRouteInjectable from "./control-plane-route.injectable";
import { controlPlanePageOf } from "./pages";

import type { ControlPlanePageId } from "./pages";

const subpageRoute = (id: Exclude<ControlPlanePageId, "overview">) =>
  getInjectable({
    id: `control-plane-${id}-route`,
    instantiate: () => ({
      path: controlPlanePageOf(id).path,
      clusterFrame: true,
      isEnabled: computed(() => true),
    }),
    injectionToken: frontEndRouteInjectionToken,
  });

export const controlPlaneApiServerRouteInjectable = subpageRoute("apiserver");
export const controlPlaneFlowControlRouteInjectable = subpageRoute("flowcontrol");
export const controlPlaneStorageRouteInjectable = subpageRoute("storage");
export const controlPlaneSchedulerRouteInjectable = subpageRoute("scheduler");
export const controlPlaneControllerManagerRouteInjectable = subpageRoute("controller-manager");
export const controlPlaneWebhooksRouteInjectable = subpageRoute("webhooks");

/** The route of each page; the overview keeps the page's first path. */
export const controlPlanePageRoutes = {
  overview: controlPlaneRouteInjectable,
  apiserver: controlPlaneApiServerRouteInjectable,
  flowcontrol: controlPlaneFlowControlRouteInjectable,
  storage: controlPlaneStorageRouteInjectable,
  scheduler: controlPlaneSchedulerRouteInjectable,
  "controller-manager": controlPlaneControllerManagerRouteInjectable,
  webhooks: controlPlaneWebhooksRouteInjectable,
} satisfies Record<ControlPlanePageId, unknown>;
