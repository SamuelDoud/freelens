/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { controlPlaneProviderInjectionToken } from "../../../common/provider";
import { genericProvider } from "../common/generic-provider";

const genericControlPlaneProviderInjectable = getInjectable({
  id: "generic-control-plane-provider",
  instantiate: () => genericProvider,
  injectionToken: controlPlaneProviderInjectionToken,
});

export default genericControlPlaneProviderInjectable;
