/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { existsSync } from "node:fs";
import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { reaction, toJS } from "mobx";
import loadKubeconfigInjectable from "../../../common/cluster/load-kubeconfig.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import detectControlPlaneProviderInjectable, {
  kubeconfigSignals,
} from "../../control-plane/main/detect-provider.injectable";
import shellEnvironmentReadyInjectable from "../../shell-sync/main/shell-environment-ready.injectable";
import { cloudPostureChannel } from "../common/state";
import { detectedCloudOf } from "../common/target";
import { AwsClusterAccess } from "./aws/aws-access";
import { AzureClusterAccess } from "./azure/azure-access";
import cloudFetchInjectable from "./cloud-fetch.injectable";
import cloudGateInjectable from "./cloud-gate.injectable";
import { ClusterClouds } from "./cluster-clouds";
import { GcpClusterAccess } from "./gcp/gcp-access";
import { runCommand } from "./run-command";

const clusterCloudsInjectable = getInjectable({
  id: "cluster-clouds",
  instantiate: (di) => {
    const getClusterById = di.inject(getClusterByIdInjectable);
    const gate = di.inject(cloudGateInjectable);
    const fetch = di.inject(cloudFetchInjectable);
    const shell = di.inject(shellEnvironmentReadyInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const logger = di.inject(loggerInjectionToken);
    const shellReady = () => shell.wait();
    const env = () => process.env;
    const now = () => Date.now();

    return new ClusterClouds({
      clusterInfo: (clusterId) => {
        const cluster = getClusterById(clusterId);

        return cluster
          ? {
              id: cluster.id,
              name: cluster.name.get(),
              preferences: toJS(cluster.preferences.cloud) ?? {},
              ...(cluster.preferences.remoteHost ? { remoteHost: cluster.preferences.remoteHost } : {}),
            }
          : undefined;
      },
      detect: async (clusterId) => {
        const cluster = getClusterById(clusterId);

        if (!cluster) {
          return undefined;
        }

        try {
          const config = await di.inject(loadKubeconfigInjectable, cluster)();
          const selection = await di.inject(detectControlPlaneProviderInjectable)(cluster);

          return {
            detected: detectedCloudOf(selection),
            signals: kubeconfigSignals(config, cluster.contextName.get()),
          };
        } catch {
          return undefined;
        }
      },
      gate,
      aws: (cluster, target) => new AwsClusterAccess(cluster, target, { gate, fetch, shellReady, now }),
      gcp: (cluster, target) =>
        new GcpClusterAccess(cluster, target, {
          gate,
          fetch,
          run: runCommand,
          env,
          shellReady,
          exists: existsSync,
          platform: process.platform,
          now,
        }),
      azure: (cluster, target) =>
        new AzureClusterAccess(cluster, target, {
          gate,
          fetch,
          run: runCommand,
          env,
          shellReady,
          platform: process.platform,
          now,
        }),
      onDisconnect: (clusterId, callback) => {
        const cluster = getClusterById(clusterId);

        if (!cluster) {
          return () => {};
        }

        return reaction(
          () => cluster.disconnected.get(),
          (disconnected) => disconnected && callback(),
        );
      },
      publishPosture: (clusterId, posture) => send(cloudPostureChannel, { clusterId, posture }),
      now,
      logInfo: (message) => logger.info(message),
    });
  },
});

export default clusterCloudsInjectable;
