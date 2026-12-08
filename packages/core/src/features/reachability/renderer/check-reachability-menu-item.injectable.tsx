/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { kubeObjectMenuItemInjectionToken } from "../../../renderer/components/kube-object-menu/kube-object-menu-item-injection-token";
import { MenuItem } from "../../../renderer/components/menu";
import navigateToReachabilityInjectable from "../common/navigate-to-reachability.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { KubeObjectMenuProps } from "../../../renderer/components/kube-object-menu/kube-object-menu";

// Offered whether reachability is on or off: the page it opens is where it is turned on.
const checkReachabilityMenuItemInjectable = getInjectable({
  id: "check-reachability-menu-item",
  instantiate: (di) => {
    // Injected when chosen: navigation is a side effect, which tests of the menus do not allow.
    const navigateToReachability = (to: string) => di.inject(navigateToReachabilityInjectable)({ to });

    return {
      kind: "Pod",
      apiVersions: ["v1"],
      enabled: computed(() => true),
      orderNumber: 40,
      Component: ({ object, toolbar }: KubeObjectMenuProps<KubeObject>) => (
        <MenuItem onClick={() => navigateToReachability(`${object.getNs()}/${object.getName()}`)}>
          <Icon material="security" interactive={toolbar} tooltip="Check reachability" />
          <span className="title">Check reachability</span>
        </MenuItem>
      ),
    };
  },
  injectionToken: kubeObjectMenuItemInjectionToken,
});

export default checkReachabilityMenuItemInjectable;
