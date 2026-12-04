/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import namespaceStoreInjectable from "../../../renderer/components/namespaces/store.injectable";
import { clusterFingerprintChannel } from "../common/channels";
import { maxFingerprintNamespaces } from "../common/drift";

/**
 * Tells the main process the shape of this frame's cluster, from what the frame lists anyway: the
 * namespaces and the kinds served. Generated skills are compared against it.
 */
const reportClusterFingerprintInjectable = getInjectable({
  id: "skills-report-cluster-fingerprint",
  instantiate: (di) => {
    const send = di.inject(sendMessageToChannelInjectionToken);
    const hostedCluster = di.inject(hostedClusterInjectable);
    const namespaceStore = di.inject(namespaceStoreInjectable);

    return {
      report: () => {
        if (!hostedCluster || !namespaceStore.isLoaded) {
          return;
        }

        send(clusterFingerprintChannel, {
          clusterId: hostedCluster.id,
          fingerprint: {
            namespaces: namespaceStore.items
              .slice(0, maxFingerprintNamespaces)
              .map((namespace) => namespace.getName())
              .sort(),
            kinds: hostedCluster.knownResources.map((resource) =>
              resource.group ? `${resource.kind}.${resource.group}` : resource.kind,
            ),
          },
        });
      },
    };
  },
});

export default reportClusterFingerprintInjectable;
