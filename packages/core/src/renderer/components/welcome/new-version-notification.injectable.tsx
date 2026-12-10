/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import * as verkit from "verkit";
import { releasesUrl } from "../../../common/vars";
import productNameInjectable from "../../../common/vars/product-name.injectable";
import { buildVersionInitializable } from "../../../features/vars/build-version/common/token";
import getLatestVersionViaChannelInjectable from "../../common/utils/get-latest-version-via-channel.injectable";

const newVersionNotificationInjectable = getInjectable({
  id: "new-version-notification",

  instantiate: (di) => {
    const productName = di.inject(productNameInjectable);
    const buildVersion = di.inject(buildVersionInitializable.stateToken);
    const currentVersion = buildVersion;
    const getLatestVersion = di.inject(getLatestVersionViaChannelInjectable);
    const logger = di.inject(loggerInjectionToken);
    const showInfoNotification = di.inject(showInfoNotificationInjectable);

    // The welcome page asks on every visit; the user is told once.
    let told = false;

    return async () => {
      if (told) {
        return;
      }

      let newVersion: string | undefined;

      try {
        newVersion = await getLatestVersion();
      } catch (error) {
        logger.error(`[WELCOME]: Failed to check latest version: ${error}`);
      }

      if (newVersion && verkit.isGreaterThan(newVersion, currentVersion)) {
        told = true;
        showInfoNotification(
          <div className="flex flex-col gap-2">
            <div>
              {productName} v{newVersion} is available! Open the{" "}
              <a
                href={`${releasesUrl}/tag/v${newVersion}`}
                target="_blank"
                rel="noreferrer"
                className="NotificationLink"
              >
                release notes
              </a>{" "}
              to learn more.
            </div>
          </div>,
        );
      }
    };
  },
});

export default newVersionNotificationInjectable;
