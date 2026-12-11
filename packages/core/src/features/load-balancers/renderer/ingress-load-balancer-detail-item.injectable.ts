/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { kubeObjectMatchesToKindAndApiVersion } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-matches-to-kind-and-api-version";
import { IngressLoadBalancer } from "./load-balancer-section";

const isIngress = kubeObjectMatchesToKindAndApiVersion("Ingress", ["networking.k8s.io/v1", "extensions/v1beta1"]);

/** The health of the load balancer in front of an Ingress, after its own details. */
const ingressLoadBalancerDetailItemInjectable = getInjectable({
  id: "ingress-load-balancer-detail-item",
  instantiate: () => ({
    Component: IngressLoadBalancer,
    isFor: isIngress,
    orderNumber: 12,
  }),
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default ingressLoadBalancerDetailItemInjectable;
