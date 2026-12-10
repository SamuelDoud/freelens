/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { join } from "node:path";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import readFileInjectable from "../../common/fs/read-file.injectable";
import writeFileInjectable from "../../common/fs/write-file.injectable";
import userPreferencesStateInjectable from "../../features/user-preferences/common/state.injectable";
import getLatestVersionInjectable from "./get-latest-version.injectable";

/** GitHub is asked at most this often, whatever asks: the start, the About dialog. */
export const checkIntervalMs = 24 * 60 * 60 * 1000;

interface LatestRelease {
  readonly checkedAt: number;
  readonly version?: string;
}

/**
 * The newest release, as last asked, kept in a file so that a check happens at most once a day
 * across restarts. With "Check for new versions" off, nothing is asked and nothing is known.
 */
const latestReleaseInjectable = getInjectable({
  id: "latest-release",
  instantiate: (di) => {
    const getLatestVersion = di.inject(getLatestVersionInjectable);
    const preferences = di.inject(userPreferencesStateInjectable);
    const logger = di.inject(loggerInjectionToken);
    const file = join(di.inject(directoryForUserDataInjectable), "latest-release.json");
    const readFile = di.inject(readFileInjectable);
    const writeFile = di.inject(writeFileInjectable);
    let known: LatestRelease | undefined;
    let checking: Promise<string | undefined> | undefined;

    const load = async (): Promise<LatestRelease> => {
      if (!known) {
        try {
          const parsed = JSON.parse(await readFile(file));

          known = {
            checkedAt: typeof parsed?.checkedAt === "number" ? parsed.checkedAt : 0,
            version: typeof parsed?.version === "string" ? parsed.version : undefined,
          };
        } catch {
          known = { checkedAt: 0 };
        }
      }

      return known;
    };

    const check = async () => {
      try {
        known = { checkedAt: Date.now(), version: await getLatestVersion() };
      } catch (error) {
        logger.warn(`[LATEST-RELEASE]: ${error}`);
        known = { ...(await load()), checkedAt: Date.now() };
      }

      try {
        await writeFile(file, JSON.stringify(known));
      } catch (error) {
        logger.warn(`[LATEST-RELEASE]: cannot keep the result: ${error}`);
      }

      return known.version;
    };

    return {
      /** What is known, without asking */
      known: async () => (preferences.checkForNewVersions ? (await load()).version : undefined),
      /** Asks GitHub when the last answer is a day old or more, and returns what is then known */
      refreshIfStale: async () => {
        if (!preferences.checkForNewVersions) {
          return undefined;
        }

        const current = await load();

        if (Date.now() - current.checkedAt < checkIntervalMs) {
          return current.version;
        }

        checking ??= check().finally(() => {
          checking = undefined;
        });

        return checking;
      },
    };
  },
});

export default latestReleaseInjectable;
