/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { PriorityLevelConfiguration } from "@freelensapp/kube-object";
import { getInjectable } from "@ogre-tools/injectable";
import { shouldShowResourceInjectionToken } from "../../../../../../features/cluster/showing-kube-resources/common/allowed-resources-injection-token";
import { getKubeApiResourceOf } from "../../../../../rbac";
import { frontEndRouteInjectionToken } from "../../../../front-end-route-injection-token";

const resource = getKubeApiResourceOf(PriorityLevelConfiguration);

const priorityLevelConfigurationsRouteInjectable = getInjectable({
  id: "prioritylevelconfigurations",

  instantiate: (di) => ({
    path: "/priority-level-configurations",
    clusterFrame: true,
    resource,
    isEnabled: di.inject(shouldShowResourceInjectionToken, resource),
  }),

  injectionToken: frontEndRouteInjectionToken,
});

export default priorityLevelConfigurationsRouteInjectable;
