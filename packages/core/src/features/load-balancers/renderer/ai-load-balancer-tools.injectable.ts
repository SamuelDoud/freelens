/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { getLoadBalancerCloudHealthChannel } from "../common/channels";
import { describeReportForAi } from "../common/describe-for-ai";
import loadBalancerEnvironmentInjectable from "./load-balancer-environment.injectable";
import { readLoadBalancer } from "./read-load-balancer";

import type { AiLoadBalancerTools } from "../../ai-chat/renderer/tool-executor";
import type { CloudLbState } from "../common/cloud";
import type { K8sObject, LbObjectKind } from "../common/objects";

/** The load balancer of one object as the AI chat's `load_balancer_health` tool reads it. Nothing here changes the cluster. */
const aiLoadBalancerToolsInjectable = getInjectable({
  id: "ai-load-balancer-tools",
  instantiate: (di): AiLoadBalancerTools => {
    const environment = di.inject(loadBalancerEnvironmentInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);

    const pathOf = (kind: LbObjectKind, namespace: string, name: string) => {
      const ns = encodeURIComponent(namespace);
      const object = encodeURIComponent(name);

      if (kind === "Service") return `/api/v1/namespaces/${ns}/services/${object}`;
      if (kind === "Ingress") return `/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${object}`;

      const version = environment.versionOf("gateway.networking.k8s.io", "Gateway");

      return version && `/apis/gateway.networking.k8s.io/${version}/namespaces/${ns}/gateways/${object}`;
    };

    return {
      health: async (kind, namespace, name) => {
        const path = pathOf(kind, namespace, name);

        if (!path) return "The cluster does not serve the Gateway API (gateway.networking.k8s.io).";

        let object: K8sObject;

        try {
          object = (await environment.get(path)) as K8sObject;
        } catch (error) {
          const status =
            (error as { statusCode?: number; code?: number })?.statusCode ?? (error as { code?: number })?.code;

          return status === 404
            ? `There is no ${kind} ${namespace}/${name}.`
            : `The ${kind} ${namespace}/${name} could not be read.`;
        }

        if (kind === "Service" && object.spec?.type !== "LoadBalancer") {
          return `The Service ${namespace}/${name} is of type ${object.spec?.type ?? "ClusterIP"}, not LoadBalancer: it has no load balancer of its own.`;
        }

        const { report, failures } = await readLoadBalancer(
          environment,
          async (refs, fresh): Promise<CloudLbState> =>
            environment.clusterId
              ? requestFromChannel(getLoadBalancerCloudHealthChannel, { clusterId: environment.clusterId, refs, fresh })
              : { state: "none", message: "" },
          kind,
          object,
        );

        return describeReportForAi(report, failures);
      },
    };
  },
});

export default aiLoadBalancerToolsInjectable;
