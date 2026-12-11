/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { kubeObjectMatchesToKindAndApiVersion } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-matches-to-kind-and-api-version";
import { ServiceLoadBalancer } from "./load-balancer-section";

const isService = kubeObjectMatchesToKindAndApiVersion("Service", ["v1"]);

/** The health of a LoadBalancer Service's load balancer, after its own details; nothing on other Services. */
const serviceLoadBalancerDetailItemInjectable = getInjectable({
  id: "service-load-balancer-detail-item",
  instantiate: () => ({
    Component: ServiceLoadBalancer,
    isFor: (object) => isService(object) && (object as { spec?: { type?: string } }).spec?.type === "LoadBalancer",
    orderNumber: 12,
  }),
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default serviceLoadBalancerDetailItemInjectable;
