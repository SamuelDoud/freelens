/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent } from "@testing-library/react";
import { computed, observable, runInAction } from "mobx";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { emptyGpuIndex } from "../common/attribution";
import { GpuIdleSettingsField } from "./gpu-idle-settings";
import gpuInventoryInjectable from "./gpu-inventory.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

import type { DiRender } from "../../../renderer/components/test-utils/renderFor";

describe("the idle-GPU setting on the Checks page", () => {
  let di: DiContainer;
  let render: DiRender;
  const hasGpus = observable.box(false);

  beforeEach(() => {
    di = getDiForUnitTesting();
    runInAction(() => hasGpus.set(false));
    di.override(gpuInventoryInjectable, () => ({
      gpuNodes: computed(() => new Map()),
      hasGpus: computed(() => hasGpus.get()),
      index: computed(() => emptyGpuIndex),
      nodesLoaded: computed(() => true),
      podsLoaded: computed(() => true),
    }));
    render = renderFor(di);
  });

  it("is not shown on a cluster without GPU nodes", () => {
    const result = render(<GpuIdleSettingsField />);

    expect(result.queryByTestId("checks-gpu-idle-settings")).not.toBeInTheDocument();
  });

  it("shows on a cluster with GPU nodes, and keeps what the user sets", () => {
    const result = render(<GpuIdleSettingsField />);

    act(() => runInAction(() => hasGpus.set(true)));

    expect(result.getByTestId("checks-gpu-idle-settings")).toHaveTextContent("A GPU is idle under");
    expect(result.getByTestId("checks-gpu-idle-window")).toHaveValue(60);

    fireEvent.change(result.getByTestId("checks-gpu-idle-window"), { target: { value: "90" } });
    fireEvent.blur(result.getByTestId("checks-gpu-idle-window"));

    expect(di.inject(userPreferencesStateInjectable).clusterChecks?.gpuIdle).toEqual({
      thresholdPercent: 5,
      windowMinutes: 90,
    });
  });
});
