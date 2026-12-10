/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable, type Injectable } from "@ogre-tools/injectable";
import { forkRepository } from "../../common/vars";
import { buildVersionInitializable } from "../../features/vars/build-version/common/token";
import downloadJsonInjectable from "../fetch/download-json.injectable";
import { pickLatestRelease } from "./pick-latest-release";

export const releasesApiUrl = `https://api.github.com/repos/${forkRepository}/releases?per_page=20`;

export type GetLatestVersion = () => Promise<string | undefined>;

/** Asks GitHub, without credentials, for the newest release of this build's repository. */
const getLatestVersionInjectable: Injectable<GetLatestVersion, unknown, void> = getInjectable({
  id: "get-latest-version",
  instantiate: (di) => {
    const downloadJson = di.inject(downloadJsonInjectable);
    const buildVersion = di.inject(buildVersionInitializable.stateToken);

    return async () => {
      const result = await downloadJson(releasesApiUrl, {
        timeout: 5000,
        headers: { Accept: "application/vnd.github+json", "User-Agent": `Freelens/${buildVersion}` },
      });

      if (!result.callWasSuccessful) {
        throw new Error(`Failed to fetch latest version: ${result.error}`);
      }
      if (!Array.isArray(result.response)) {
        throw new Error("Invalid response from GitHub");
      }

      return pickLatestRelease(result.response, buildVersion);
    };
  },
});

export default getLatestVersionInjectable;
