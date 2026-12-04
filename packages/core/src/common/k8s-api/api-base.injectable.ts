/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeMainApiWriteInjectionToken } from "../../features/change-records/common/main-write-router";
import { apiPrefix } from "../vars";
import isDebuggingInjectable from "../vars/is-debugging.injectable";
import isDevelopmentInjectable from "../vars/is-development.injectable";
import { apiBaseHostHeaderInjectionToken, apiBaseServerAddressInjectionToken } from "./api-base-configs";
import createJsonApiInjectable from "./create-json-api.injectable";

const apiBaseInjectable = getInjectable({
  id: "api-base",
  instantiate: (di) => {
    const createJsonApi = di.inject(createJsonApiInjectable);
    const isDebugging = di.inject(isDebuggingInjectable);
    const isDevelopment = di.inject(isDevelopmentInjectable);
    const serverAddress = di.inject(apiBaseServerAddressInjectionToken);
    const hostHeaderValue = di.inject(apiBaseHostHeaderInjectionToken);

    const apiBase = createJsonApi(
      {
        serverAddress,
        apiBase: apiPrefix,
        debug: isDevelopment || isDebugging,
      },
      hostHeaderValue
        ? {
            headers: {
              Host: hostHeaderValue,
            },
          }
        : {},
    );

    // The writes that change a cluster (helm, kubectl apply) go through the change pipeline of the
    // cluster frame that makes them; anywhere else, nothing is registered and they go as they are.
    for (const method of ["post", "put", "patch", "del"] as const) {
      const original = apiBase[method].bind(apiBase) as (...args: unknown[]) => Promise<unknown>;

      (apiBase as unknown as Record<typeof method, unknown>)[method] = (
        path: string,
        params?: { data?: unknown; query?: Record<string, unknown> },
        reqInit?: unknown,
      ) => {
        const [route] = di.injectMany(routeMainApiWriteInjectionToken);
        const routed = route?.({
          method,
          path,
          data: params?.data,
          query: params?.query,
          send: (query) =>
            original(path, { ...(params ?? {}), query: { ...(params?.query ?? {}), ...(query ?? {}) } }, reqInit),
        });

        return routed ?? original(path, params, reqInit);
      };
    }

    return apiBase;
  },
});

export default apiBaseInjectable;
