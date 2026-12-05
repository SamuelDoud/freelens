/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { renderFor } from "../../../../renderer/components/test-utils/renderFor";
import podStoreInjectable from "../../../../renderer/components/workloads-pods/store.injectable";
import { getDiForUnitTesting } from "../../../../renderer/getDiForUnitTesting";
import { PodRowItem } from "./pod-row-item";
import { PodRowUsageCell } from "./pod-row-usage-cell";

import type { PodStore } from "../../../../renderer/components/workloads-pods/store";
import type { PodRowCells } from "./pod-row-item";

const item = new PodRowItem([
  1,
  "web-0",
  "shop",
  [],
  0,
  [],
  "node-1",
  "Burstable",
  0,
  "Running",
  null,
  null,
  null,
  null,
  "Running",
] as unknown as PodRowCells);

describe("<PodRowUsageCell />", () => {
  let usage: { cpu: number; memory: number } | undefined;
  let render: ReturnType<typeof renderFor>;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(podStoreInjectable, () => ({ getKubeMetricsByName: () => usage }) as unknown as PodStore);
    render = renderFor(di);
  });

  it("shows a dash until the pod has metrics, never NaN", () => {
    usage = undefined;

    expect(render(<PodRowUsageCell item={item} kind="cpu" />).container).toHaveTextContent("—");
    expect(render(<PodRowUsageCell item={item} kind="memory" />).container).toHaveTextContent("—");
  });

  it("shows CPU in cores and memory in binary units", () => {
    usage = { cpu: 0.25, memory: 3 * 1024 * 1024 };

    expect(render(<PodRowUsageCell item={item} kind="cpu" />).container).toHaveTextContent("0.250");
    expect(render(<PodRowUsageCell item={item} kind="memory" />).container).toHaveTextContent("3.0Mi");
  });
});
