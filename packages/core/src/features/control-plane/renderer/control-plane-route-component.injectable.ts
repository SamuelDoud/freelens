/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import { controlPlanePageRoutes } from "../common/control-plane-page-routes.injectable";
import { controlPlanePageComponents } from "./control-plane-page";

import type { ControlPlanePageId } from "../common/pages";

const routeComponent = (page: ControlPlanePageId) =>
  getInjectable({
    id: page === "overview" ? "control-plane-route-component" : `control-plane-${page}-route-component`,
    instantiate: (di) => ({
      route: di.inject(controlPlanePageRoutes[page]),
      Component: controlPlanePageComponents[page],
    }),
    injectionToken: routeSpecificComponentInjectionToken,
  });

export const controlPlaneRouteComponentInjectable = routeComponent("overview");
export const controlPlaneApiServerRouteComponentInjectable = routeComponent("apiserver");
export const controlPlaneFlowControlRouteComponentInjectable = routeComponent("flowcontrol");
export const controlPlaneStorageRouteComponentInjectable = routeComponent("storage");
export const controlPlaneSchedulerRouteComponentInjectable = routeComponent("scheduler");
export const controlPlaneControllerManagerRouteComponentInjectable = routeComponent("controller-manager");
export const controlPlaneWebhooksRouteComponentInjectable = routeComponent("webhooks");
