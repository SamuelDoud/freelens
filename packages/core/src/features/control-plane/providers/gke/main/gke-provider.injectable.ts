/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { controlPlaneProviderInjectionToken } from "../../../common/provider";
import { gkeProvider } from "../common/gke-provider";

const gkeControlPlaneProviderInjectable = getInjectable({
  id: "gke-control-plane-provider",
  instantiate: () => gkeProvider,
  injectionToken: controlPlaneProviderInjectionToken,
});

export default gkeControlPlaneProviderInjectable;
