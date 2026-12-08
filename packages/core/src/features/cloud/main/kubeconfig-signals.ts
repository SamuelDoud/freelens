/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeConfigData } from "../../../common/kube-config";
import type { KubeconfigSignals } from "../common/target";

/** The kubeconfig entry of a context as the kubeconfig has it: server, names, and the user's credential plugin. */
export const kubeconfigSignalsOf = (config: KubeConfigData, contextName: string): KubeconfigSignals => {
  const context = config.getContextObject(contextName);
  const cluster = context ? config.getCluster(context.cluster) : null;
  const user = context ? config.getUser(context.user) : null;
  const exec = user?.exec as { command?: string; args?: string[]; env?: { name: string; value: string }[] } | undefined;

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
          },
        }
      : {}),
  };
};
