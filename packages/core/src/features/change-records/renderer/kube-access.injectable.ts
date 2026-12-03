/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { apiBaseServerAddressInjectionToken } from "../../../common/k8s-api/api-base-configs";
import createKubeJsonApiInjectable from "../../../common/k8s-api/create-kube-json-api.injectable";
import { apiKubePrefix } from "../../../common/vars";
import { toKubeRequestError } from "./kube-access";

import type { KubeAccess } from "./kube-access";

/**
 * The cluster's API for the changes: the same proxy as the rest of the frame, without the
 * notification that the frame's API shows for every 403. A denied dry run or a lease the user may
 * not take is an answer the change shows, not an error to pop up.
 */
const changeKubeAccessInjectable = getInjectable({
  id: "change-kube-access",
  instantiate: (di): KubeAccess => {
    const api = di.inject(createKubeJsonApiInjectable)({
      serverAddress: di.inject(apiBaseServerAddressInjectionToken),
      apiBase: apiKubePrefix,
    });

    return async ({ method, path, query, body, contentType, changeTag }) => {
      const headers: Record<string, string> = {
        ...(contentType ? { "content-type": contentType } : {}),
        ...(changeTag ? { "x-freelens-change": changeTag } : {}),
      };
      const init = { headers };
      const params = { ...(query ? { query } : {}), ...(body !== undefined ? { data: body as never } : {}) };

      try {
        switch (method) {
          case "GET":
            return (await api.get(path, params as never, init)) as never;
          case "POST":
            return (await api.post(path, params as never, init)) as never;
          case "PUT":
            return (await api.put(path, params as never, init)) as never;
          case "PATCH":
            return (await api.patch(path, params as never, init)) as never;
          case "DELETE":
            return (await api.del(path, params as never, init)) as never;
        }
      } catch (error) {
        throw toKubeRequestError(error);
      }
    };
  },
});

export default changeKubeAccessInjectable;
