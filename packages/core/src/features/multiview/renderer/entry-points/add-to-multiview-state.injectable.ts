/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

/** The cluster the "Add to multiview" dialog is open for, if it is. */
const addToMultiViewStateInjectable = getInjectable({
  id: "add-to-multiview-state",
  instantiate: () => observable.box<{ clusterId: string; clusterName: string } | undefined>(undefined),
});

export default addToMultiViewStateInjectable;
