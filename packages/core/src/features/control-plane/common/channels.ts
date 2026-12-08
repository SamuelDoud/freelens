/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { ControlPlaneComponent } from "./catalog";
import type { ControlPlaneRange, ControlPlaneStatus, ControlPlaneView, HealthReport, HealthWindow } from "./summary";

/**
 * The page's poll: each request keeps the cluster's live sampling going, and sampling stops a
 * minute after the last one.
 */
export const controlPlaneViewChannel = getRequestChannel<
  { readonly clusterId: string; readonly range: ControlPlaneRange },
  ControlPlaneView | undefined
>("control-plane:view");

/** The page was hidden: live sampling pauses at once. */
export const controlPlanePauseChannel = getMessageChannel<{ readonly clusterId: string }>("control-plane:pause");

/** What the background probe knows; it never starts sampling. */
export const controlPlaneStatusChannel = getRequestChannel<
  { readonly clusterId: string },
  ControlPlaneStatus | undefined
>("control-plane:status");

/** For the AI tool: on demand, from the live buffers or two samples ten seconds apart. */
export const controlPlaneHealthChannel = getRequestChannel<
  { readonly clusterId: string; readonly window: HealthWindow; readonly component?: ControlPlaneComponent },
  HealthReport | undefined
>("control-plane:health");
