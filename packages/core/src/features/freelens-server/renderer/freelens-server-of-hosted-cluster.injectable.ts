/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { apiKubePrefix } from "../../../common/vars";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { freelensServerApiPath, hasFeature } from "../common/marker";

import type { IComputedValue } from "mobx";

import type { FreelensServerFeature } from "../common/marker";

export interface FreelensServerOfHostedCluster {
  /** Whether the requests of this frame's cluster go through its Freelens server now. */
  readonly inServerMode: boolean;
  /**
   * Where the server's own endpoints answer while in server mode, as a path of the cluster frame's
   * origin: `${baseUrl}/timeline` is `GET /freelens/v1/timeline` of the server, asked with the
   * user's own credentials. Undefined otherwise.
   */
  readonly baseUrl: string | undefined;
  /** Whether the server offers a feature, while in server mode. */
  has(feature: FreelensServerFeature): boolean;
}

/**
 * The Freelens server of the cluster this frame shows, for the features that use the server's
 * endpoints when the cluster is on it, such as the shared Pods rows and the timeline's history.
 */
const freelensServerOfHostedClusterInjectable = getInjectable({
  id: "freelens-server-of-hosted-cluster",
  instantiate: (di): IComputedValue<FreelensServerOfHostedCluster> => {
    const cluster = di.inject(hostedClusterInjectable);

    return computed(() => {
      const status = cluster?.freelensServer.get();
      const inServerMode = status?.mode === "server";

      return {
        inServerMode,
        baseUrl: inServerMode ? `${apiKubePrefix}${freelensServerApiPath}` : undefined,
        has: (feature) => inServerMode && hasFeature(status, feature),
      };
    });
  },
});

export default freelensServerOfHostedClusterInjectable;
