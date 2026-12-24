/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { computed, observable, reaction, runInAction, untracked } from "mobx";
import { isFullyLoaded } from "../../../common/k8s-api/is-fully-loaded";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import nodeStoreInjectable from "../../../renderer/components/nodes/store.injectable";
import podStoreInjectable from "../../../renderer/components/workloads-pods/store.injectable";
import { gpuIndexOf, gpuNodesOf } from "../common/attribution";
import { gpuPresenceChannel } from "../common/channels";

import type { IComputedValue } from "mobx";

import type { GpuIndex } from "../common/attribution";
import type { GpuNode } from "../common/resources";

/** Node status changes all the time on a large cluster: the GPU nodes are looked for at most this often. */
export const gpuNodesDelayMs = 5_000;
/** Pods come and go faster still: the GPU pods are indexed again at most this often while a GPU view is open. */
export const gpuPodsDelayMs = 2_000;

export interface GpuInventory {
  readonly gpuNodes: IComputedValue<ReadonlyMap<string, GpuNode>>;
  readonly hasGpus: IComputedValue<boolean>;
  /** The pods that hold or wait for GPUs and the exporters, over the pods the window holds. Read only by GPU views. */
  readonly index: IComputedValue<GpuIndex>;
  readonly nodesLoaded: IComputedValue<boolean>;
  readonly podsLoaded: IComputedValue<boolean>;
}

const signatureOf = (nodes: ReadonlyMap<string, GpuNode>) =>
  [...nodes.values()]
    .map(
      ({ name, resources, ready, model }) =>
        `${name}:${ready}:${model ?? ""}:${resources.map((each) => `${each.name}=${each.capacity}/${each.allocatable}`).join(",")}`,
    )
    .join(";");

/**
 * The cluster's GPU nodes, from the nodes the window already holds: no request of its own. The scan
 * is a pass over each node's capacity keys, at most every five seconds; on a cluster without GPU
 * nodes it is all that runs.
 */
const gpuInventoryInjectable = getInjectable({
  id: "gpu-inventory",
  instantiate: (di): GpuInventory => {
    const nodeStore = di.inject(nodeStoreInjectable);
    const podStore = di.inject(podStoreInjectable);
    const clusterId = di.inject(hostedClusterIdInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const scan = () => gpuNodesOf(untracked(() => nodeStore.items.slice()));
    const initial = scan();
    const nodes = observable.box<ReadonlyMap<string, GpuNode>>(initial, { deep: false });
    let signature = signatureOf(initial);
    const podsTick = observable.box(0);

    reaction(
      // Reading the length subscribes to every change of the list, without copying it on every event.
      () => {
        nodeStore.items.length;

        return {};
      },
      () => {
        const found = scan();
        const next = signatureOf(found);

        if (next !== signature) {
          signature = next;
          runInAction(() => nodes.set(found));
        }
      },
      { delay: gpuNodesDelayMs },
    );

    const hasGpus = computed(() => nodes.get().size > 0);

    // Only a cluster with GPUs is told about, and one that lost them: a cluster without any sends nothing.
    let reported = 0;

    reaction(
      () => nodes.get().size,
      (count) => {
        if (clusterId && (count > 0 || reported > 0)) {
          reported = count;
          send(gpuPresenceChannel, { clusterId, gpuNodes: count });
        }
      },
      { fireImmediately: true },
    );

    reaction(
      () => {
        if (!hasGpus.get()) return undefined;

        podStore.items.length;

        return {};
      },
      () => runInAction(() => podsTick.set(podsTick.get() + 1)),
      { delay: gpuPodsDelayMs },
    );

    return {
      gpuNodes: computed(() => nodes.get()),
      hasGpus,
      index: computed(() => {
        podsTick.get();

        return gpuIndexOf(
          nodes.get(),
          untracked(() => podStore.items.slice()),
        );
      }),
      nodesLoaded: computed(() => nodeStore.isLoaded),
      podsLoaded: computed(() => isFullyLoaded(podStore)),
    };
  },
});

export default gpuInventoryInjectable;
