/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import loadKubeconfigInjectable from "../../../common/cluster/load-kubeconfig.injectable";
import { selectProvider } from "../common/detection";
import { controlPlaneProviderInjectionToken } from "../common/provider";

import type { Cluster } from "../../../common/cluster/cluster";
import type { KubeConfigData } from "../../../common/kube-config";
import type { ProviderSelection } from "../common/detection";
import type { DetectionSignals, NodeSignal } from "../common/provider";

export interface DetectionExtras {
  /** The server version, when the caller has it fresher than the cluster's metadata. */
  readonly version?: string;
  readonly node?: NodeSignal;
}

export type DetectControlPlaneProvider = (cluster: Cluster, extras?: DetectionExtras) => Promise<ProviderSelection>;

/** The signals of the kubeconfig entry of the cluster's context, as the kubeconfig has them. */
export const kubeconfigSignals = (
  config: KubeConfigData,
  contextName: string,
): Pick<DetectionSignals, "server" | "contextName" | "clusterName" | "userName" | "exec"> => {
  const context = config.getContextObject(contextName);
  const cluster = context ? config.getCluster(context.cluster) : null;
  const user = context ? config.getUser(context.user) : null;
  const exec = user?.exec as
    | { command?: string; args?: string[]; env?: { name: string; value: string }[]; provideClusterInfo?: boolean }
    | undefined;

  return {
    server: cluster?.server ?? "",
    contextName,
    clusterName: context?.cluster ?? "",
    userName: context?.user ?? "",
    ...(exec?.command
      ? {
          exec: {
            command: exec.command,
            args: exec.args ?? [],
            env: Object.fromEntries((exec.env ?? []).map(({ name, value }) => [name, value])),
            ...(exec.provideClusterInfo ? { provideClusterInfo: true } : {}),
          },
        }
      : {}),
  };
};

/**
 * Picks the cluster's control-plane provider from what Freelens already holds: the kubeconfig
 * entry, the version and discovery. It sends no request.
 */
const detectControlPlaneProviderInjectable = getInjectable({
  id: "detect-control-plane-provider",
  instantiate: (di): DetectControlPlaneProvider => {
    const providers = di.injectMany(controlPlaneProviderInjectionToken);

    return async (cluster, extras = {}) => {
      const config = await di.inject(loadKubeconfigInjectable, cluster)();
      const version = extras.version ?? cluster.version.get();

      return selectProvider(providers, {
        ...kubeconfigSignals(config, cluster.contextName.get()),
        ...(version && version !== "unknown" ? { version } : {}),
        apiGroups: [...new Set(cluster.knownResources.map(({ group }) => group))],
        ...(extras.node ? { node: extras.node } : {}),
        ...(cluster.preferences.cloud?.provider ? { choice: cluster.preferences.cloud.provider } : {}),
      });
    };
  },
});

export default detectControlPlaneProviderInjectable;
