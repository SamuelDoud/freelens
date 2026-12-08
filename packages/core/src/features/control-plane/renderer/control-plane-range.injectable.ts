/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

import type { IObservableValue } from "mobx";

import type { ControlPlaneRange } from "../common/summary";

/** The time range the Control plane page shows; the AI tool reports it with the current view. */
const controlPlaneRangeInjectable = getInjectable({
  id: "control-plane-range",
  instantiate: (): IObservableValue<ControlPlaneRange> => observable.box<ControlPlaneRange>("live"),
});

export default controlPlaneRangeInjectable;
