/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { genericProviderId } from "../../../common/provider";
import { genericDocs, genericNotExposed, genericSources } from "./generic-mappings";
import { genericPermissions } from "./generic-permissions";

import type { ControlPlaneProvider } from "../../../common/provider";

/** Every cluster's provider when no other claims it, from the Kubernetes API alone. */
export const genericProvider: ControlPlaneProvider = {
  id: genericProviderId,
  name: "Kubernetes",
  badge: "K8s",
  // Never selected by detection: it is what is left when no other provider claims the cluster.
  detect: () => undefined,
  sources: genericSources,
  notExposed: genericNotExposed,
  permissions: genericPermissions,
  docs: genericDocs,
};
