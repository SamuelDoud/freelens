/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { apiBaseServerAddressInjectionToken } from "../../../common/k8s-api/api-base-configs";
import createKubeJsonApiInjectable from "../../../common/k8s-api/create-kube-json-api.injectable";
import { apiKubePrefix } from "../../../common/vars";
import { toKubeRequestError } from "../../change-records/renderer/kube-access";

import type { TimelineKubeGet } from "../common/collect";

// The API server answers with only the metadata of the objects. It does not fall back from one
// form to the other: a list has to ask for the list form, an object for the object form.
const metadataAccept = (list: boolean) =>
  `application/json;as=${list ? "PartialObjectMetadataList" : "PartialObjectMetadata"};g=meta.k8s.io;v=v1,application/json`;

/**
 * The cluster's API for the timeline: the frame's proxy, without the notification the frame's API
 * shows for a 403. A source the user may not read is a note in the timeline, not an error to pop up.
 */
const timelineKubeInjectable = getInjectable({
  id: "timeline-kube",
  instantiate: (di): TimelineKubeGet => {
    const api = di.inject(createKubeJsonApiInjectable)({
      serverAddress: di.inject(apiBaseServerAddressInjectionToken),
      apiBase: apiKubePrefix,
    });

    return async (path, { query, metadataOnly, list, signal } = {}) => {
      try {
        return (await api.get(path, query ? { query } : undefined, {
          ...(metadataOnly ? { headers: { accept: metadataAccept(list === true) } } : {}),
          ...(signal ? { signal } : {}),
        })) as never;
      } catch (error) {
        if (signal?.aborted) throw error;

        throw toKubeRequestError(error);
      }
    };
  },
});

export default timelineKubeInjectable;
