/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { bytesToUnits } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import podStoreInjectable from "../../../../renderer/components/workloads-pods/store.injectable";

import type { PodStore } from "../../../../renderer/components/workloads-pods/store";
import type { PodRowItem } from "./pod-row-item";

export type PodRowUsageKind = "cpu" | "memory";

const memoryText = (bytes: number) =>
  bytes < 1024 ? `${(bytes / 1024).toFixed(1)}Ki` : bytesToUnits(bytes, { precision: 1 }).replace(/B$/, "");

/** The usage of a row's pod as metrics-server reports it; a dash until it has. */
const NonInjectedPodRowUsageCell = observer(
  ({ item, kind, podStore }: { item: PodRowItem; kind: PodRowUsageKind; podStore: PodStore }) => {
    const usage = podStore.getKubeMetricsByName(item.getNs(), item.getName());

    if (!usage) return <span>—</span>;

    return <span>{kind === "cpu" ? usage.cpu.toFixed(3) : memoryText(usage.memory)}</span>;
  },
);

export const PodRowUsageCell = withInjectables<{ podStore: PodStore }, { item: PodRowItem; kind: PodRowUsageKind }>(
  NonInjectedPodRowUsageCell,
  { getProps: (di, props) => ({ ...props, podStore: di.inject(podStoreInjectable) }) },
);
