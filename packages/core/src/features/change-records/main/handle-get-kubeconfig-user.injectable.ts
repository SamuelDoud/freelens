/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import loadKubeconfigInjectable from "../../../common/cluster/load-kubeconfig.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { getKubeconfigUserChannel } from "../common/channels";

const handleGetKubeconfigUserInjectable = getRequestChannelListenerInjectable({
  id: "handle-get-kubeconfig-user",
  channel: getKubeconfigUserChannel,
  getHandler: (di) => {
    const getClusterById = di.inject(getClusterByIdInjectable);

    return async ({ clusterId }) => {
      const cluster = getClusterById(clusterId);

      if (!cluster) {
        return undefined;
      }

      const config = await di.inject(loadKubeconfigInjectable, cluster)();
      const context = config.contexts.find((candidate) => candidate.name === cluster.contextName.get());

      return context?.user || undefined;
    };
  },
});

export default handleGetKubeconfigUserInjectable;
