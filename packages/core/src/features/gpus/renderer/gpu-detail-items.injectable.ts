/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { podGpuRequests } from "../common/resources";
import { GpuDetails } from "./gpu-details";
import gpuInventoryInjectable from "./gpu-inventory.injectable";

/** A node's GPU section: only for a node that has GPUs. */
export const nodeGpuDetailItemInjectable = getInjectable({
  id: "node-gpu-detail-item",
  instantiate: (di) => {
    const inventory = di.inject(gpuInventoryInjectable);

    return {
      Component: GpuDetails,
      isFor: (object) => object.kind === "Node" && inventory.gpuNodes.get().has(object.getName()),
      orderNumber: 15,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

/**
 * A pod's GPU section: only for a pod that asks for GPUs. A pod an exporter labels without one is
 * not shown, as such a label may come from a pipeline rather than the GPU.
 */
export const podGpuDetailItemInjectable = getInjectable({
  id: "pod-gpu-detail-item",
  instantiate: (di) => {
    const inventory = di.inject(gpuInventoryInjectable);

    return {
      Component: GpuDetails,
      isFor: (object) =>
        object.kind === "Pod" && inventory.hasGpus.get() && podGpuRequests(object as never) !== undefined,
      orderNumber: 15,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});
