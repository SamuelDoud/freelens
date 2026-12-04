/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { showErrorNotificationInjectable, showInfoNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import { beforeClusterFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { watchServerNotices } from "./server-notices";

const showServerNoticesInjectable = getInjectable({
  id: "show-freelens-server-notices",
  instantiate: (di) => ({
    run: () => {
      const cluster = di.inject(hostedClusterInjectable);

      if (cluster) {
        watchServerNotices({
          cluster,
          showInfoNotification: di.inject(showInfoNotificationInjectable),
          showErrorNotification: di.inject(showErrorNotificationInjectable),
        });
      }
    },
  }),
  injectionToken: beforeClusterFrameStartsSecondInjectionToken,
});

export default showServerNoticesInjectable;
