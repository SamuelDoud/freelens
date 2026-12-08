/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { controlPlaneProviderInjectionToken } from "../../../common/provider";
import { eksProvider } from "../common/eks-provider";

const eksControlPlaneProviderInjectable = getInjectable({
  id: "eks-control-plane-provider",
  instantiate: () => eksProvider,
  injectionToken: controlPlaneProviderInjectionToken,
});

export default eksControlPlaneProviderInjectable;
