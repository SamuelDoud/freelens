/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { controlPlaneProviderInjectionToken } from "../../../common/provider";
import { aksProvider } from "../common/aks-provider";

const aksControlPlaneProviderInjectable = getInjectable({
  id: "aks-control-plane-provider",
  instantiate: () => aksProvider,
  injectionToken: controlPlaneProviderInjectionToken,
});

export default aksControlPlaneProviderInjectable;
