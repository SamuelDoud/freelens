/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import assert from "node:assert";
import { apiKubeInjectionToken } from "@freelensapp/kube-api";
import { storesAndApisCanBeCreatedInjectionToken } from "@freelensapp/kube-api-specifics";
import { showErrorNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import { apiBaseServerAddressInjectionToken } from "../../common/k8s-api/api-base-configs";
import createKubeJsonApiInjectable from "../../common/k8s-api/create-kube-json-api.injectable";
import { apiKubePrefix } from "../../common/vars";
import { bodyOfDirectWrite } from "../../features/change-records/renderer/api-writes";
import routeApiWritesInjectable from "../../features/change-records/renderer/route-api-writes.injectable";

import type { KubeJsonApi } from "@freelensapp/kube-api";

import type { ApiWrite, ApiWriteMethod } from "../../features/change-records/renderer/api-writes";
import type { RouteApiWrite } from "../../features/change-records/renderer/route-api-writes.injectable";

/**
 * Every write of the frame's API goes through the change pipeline: a lock on the object is asked
 * about, the write is tried in a dry run and made with a precondition, and it is recorded. The
 * pipeline is found when the first write is made; a frame without one (a test without a cluster)
 * writes directly.
 */
function routeWritesThroughChangePipeline(apiKube: KubeJsonApi, getRoute: () => RouteApiWrite) {
  let route: RouteApiWrite | null | undefined;
  const resolve = () => {
    if (route === undefined) {
      try {
        route = getRoute();
      } catch {
        route = null;
      }
    }

    return route;
  };

  for (const method of ["post", "put", "patch", "del"] as ApiWriteMethod[]) {
    const original = apiKube[method].bind(apiKube) as (...args: unknown[]) => Promise<unknown>;

    (apiKube as unknown as Record<ApiWriteMethod, unknown>)[method] = (
      path: string,
      params?: { data?: unknown; query?: Record<string, unknown> },
      reqInit?: { headers?: Record<string, string> },
    ) => {
      const write: ApiWrite = {
        method,
        path,
        data: params?.data,
        query: params?.query,
        contentType: reqInit?.headers?.["content-type"],
      };

      return resolve()?.(write) ?? original(path, params && { ...params, data: bodyOfDirectWrite(write) }, reqInit);
    };
  }
}

const apiKubeInjectable = getInjectable({
  id: "api-kube",
  instantiate: (di) => {
    assert(di.inject(storesAndApisCanBeCreatedInjectionToken), "apiKube is only available in certain environments");
    const createKubeJsonApi = di.inject(createKubeJsonApiInjectable);
    const apiBaseServerAddress = di.inject(apiBaseServerAddressInjectionToken);
    const showErrorNotification = di.inject(showErrorNotificationInjectable);

    // No `Host` header: `apiBaseServerAddress` is the frame's own origin, which
    // already is the host freelens-proxy routes on, so Chromium sends it.
    const apiKube = createKubeJsonApi({
      serverAddress: apiBaseServerAddress,
      apiBase: apiKubePrefix,
    });

    routeWritesThroughChangePipeline(apiKube, () => di.inject(routeApiWritesInjectable));

    apiKube.onError.addListener((error, res) => {
      switch (res.status) {
        case 403:
          error.isUsedForNotification = true;
          showErrorNotification(error);
          break;
      }
    });

    return apiKube;
  },
  injectionToken: apiKubeInjectionToken,
});

export default apiKubeInjectable;
