/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { apiBaseServerAddressInjectionToken } from "../../../common/k8s-api/api-base-configs";
import createKubeJsonApiInjectable from "../../../common/k8s-api/create-kube-json-api.injectable";
import { apiKubePrefix } from "../../../common/vars";

export type ReachabilityGet = (path: string, query?: Record<string, string | number>) => Promise<unknown>;

/** The reads of the reachability view, without the frame's notification of a 403: a list the user may not read is a note on the page. */
const reachabilityApiInjectable = getInjectable({
  id: "reachability-api",
  instantiate: (di): ReachabilityGet => {
    const api = di.inject(createKubeJsonApiInjectable)({
      serverAddress: di.inject(apiBaseServerAddressInjectionToken),
      apiBase: apiKubePrefix,
    });

    return (path, query) => api.get(path, query ? { query } : undefined);
  },
});

export default reachabilityApiInjectable;
