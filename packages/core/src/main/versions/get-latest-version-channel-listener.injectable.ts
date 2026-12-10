/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getLatestVersionChannel } from "../../common/utils/get-latest-version-channel";
import latestReleaseInjectable from "./latest-release.injectable";

/** The welcome page asks on each visit; it gets what is known, and GitHub is not asked. */
const getLatestVersionChannelListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-latest-version-channel-listener",
  channel: getLatestVersionChannel,
  getHandler: (di) => {
    const latestRelease = di.inject(latestReleaseInjectable);

    return () => latestRelease.known();
  },
});

export default getLatestVersionChannelListenerInjectable;
