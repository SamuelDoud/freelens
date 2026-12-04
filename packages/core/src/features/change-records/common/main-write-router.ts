/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectionToken } from "@ogre-tools/injectable";

/**
 * A write the frame asks the main process to make for it (helm, kubectl apply), as the frame's
 * `apiBase` sends it.
 */
export interface MainApiWrite {
  readonly method: "post" | "put" | "patch" | "del";
  readonly path: string;
  readonly data?: unknown;
  readonly query?: Record<string, unknown>;
  /** Sends the request as it was asked for: the change itself, or with `?dryRun=All` its dry run. */
  readonly send: (query?: Record<string, unknown>) => Promise<unknown>;
}

/**
 * Takes a write of `apiBase` through the change pipeline in a cluster frame: undefined for a
 * request that changes no cluster, which then goes as it is.
 */
export type RouteMainApiWrite = (write: MainApiWrite) => Promise<unknown> | undefined;

export const routeMainApiWriteInjectionToken = getInjectionToken<RouteMainApiWrite>({
  id: "route-main-api-write",
});
