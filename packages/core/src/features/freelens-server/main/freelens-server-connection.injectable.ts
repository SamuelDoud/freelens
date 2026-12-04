/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { ApiException } from "@kubernetes/client-node";
import { getInjectable, lifecycleEnum } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import loadKubeconfigInjectable from "../../../common/cluster/load-kubeconfig.injectable";
import writeFileInjectable from "../../../common/fs/write-file.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import broadcastConnectionUpdateInjectable from "../../../main/cluster/broadcast-connection-update.injectable";
import createCoreApiInjectable from "../../../main/cluster/create-core-api.injectable";
import freelensK8sProxyManagerInjectable from "../../../main/cluster/freelens-k8s-proxy-manager.injectable";
import loadProxyKubeconfigInjectable from "../../../main/cluster/load-proxy-kubeconfig.injectable";
import { freelensServerMarker, parseFreelensServerMarker } from "../common/marker";
import { FreelensServerConnection } from "./freelens-server-connection";
import freelensServerRouteInjectable from "./freelens-server-route.injectable";
import probeFreelensServerInjectable from "./probe-freelens-server.injectable";
import { canListKubeconfig, serverOverlay } from "./server-kubeconfig";

import type { Cluster } from "../../../common/cluster/cluster";

const freelensServerConnectionInjectable = getInjectable({
  id: "freelens-server-connection",
  instantiate: (di, cluster) => {
    const loadProxyKubeconfig = di.inject(loadProxyKubeconfigInjectable, cluster);
    const loadKubeconfig = di.inject(loadKubeconfigInjectable, cluster);
    const createCoreApi = di.inject(createCoreApiInjectable);
    const writeFile = di.inject(writeFileInjectable);
    const joinPaths = di.inject(joinPathsInjectable);
    const directoryForUserData = di.inject(directoryForUserDataInjectable);
    const proxyManager = di.inject(freelensK8sProxyManagerInjectable, cluster);

    return new FreelensServerConnection({
      cluster,
      logger: di.inject(loggerInjectionToken),
      route: di.inject(freelensServerRouteInjectable, cluster),
      probe: (marker) => di.inject(probeFreelensServerInjectable)(marker),
      broadcastConnectionUpdate: di.inject(broadcastConnectionUpdateInjectable, cluster),
      restartProxy: () => proxyManager.restart(),
      readMarker: async () => {
        const api = createCoreApi(await loadProxyKubeconfig());

        try {
          const configMap = await api.readNamespacedConfigMap(freelensServerMarker);

          return parseFreelensServerMarker(configMap.data);
        } catch (error) {
          // No marker, or no right to read it: no server for this user.
          if (error instanceof ApiException && (error.code === 404 || error.code === 403)) {
            return undefined;
          }

          throw error;
        }
      },
      readKubeconfig: async () => {
        const config = await loadKubeconfig();
        const context = config.getContextObject(cluster.contextName.get());
        const user = context ? config.getUser(context.user) : null;
        const hasCertificate = Boolean(user?.certData || user?.certFile);
        const hasOther = Boolean(user?.token || user?.exec || user?.authProvider || user?.username);

        return {
          clusterName: context?.cluster ?? "",
          certificateOnly: hasCertificate && !hasOther,
          listable: canListKubeconfig(cluster.kubeConfigPath.get()),
        };
      },
      writeOverlay: async (clusterName, marker) => {
        const path = joinPaths(directoryForUserData, "freelens-server", `${cluster.id}.kubeconfig`);

        await writeFile(path, serverOverlay(clusterName, marker), { mode: 0o600 });

        return path;
      },
    });
  },
  lifecycle: lifecycleEnum.keyedSingleton({
    getInstanceKey: (di, cluster: Cluster) => cluster.id,
  }),
});

export default freelensServerConnectionInjectable;
