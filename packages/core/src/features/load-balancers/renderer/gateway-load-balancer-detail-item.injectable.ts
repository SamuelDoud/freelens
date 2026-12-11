/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { kubeObjectMatchesToKindAndApiVersion } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-matches-to-kind-and-api-version";
import { GatewayLoadBalancer } from "./load-balancer-section";

const isGateway = kubeObjectMatchesToKindAndApiVersion("Gateway", [
  "gateway.networking.k8s.io/v1",
  "gateway.networking.k8s.io/v1beta1",
]);

/** The health of a Gateway and the Service that carries its traffic, after its own details. */
const gatewayLoadBalancerDetailItemInjectable = getInjectable({
  id: "gateway-load-balancer-detail-item",
  instantiate: () => ({
    Component: GatewayLoadBalancer,
    isFor: isGateway,
    orderNumber: 12,
  }),
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default gatewayLoadBalancerDetailItemInjectable;
