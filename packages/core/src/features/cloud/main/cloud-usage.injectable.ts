/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { ClusterMetadataKey } from "../../../common/cluster-types";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { readCloudPreferences } from "../common/preferences";
import { cloudNoticeChannel, cloudUsageStateChannel } from "../common/state";
import { CloudUsage } from "./cloud-usage";
import cloudUsageDirectoryInjectable from "./cloud-usage-directory.injectable";

const monthFile = /^(\d{4}-\d{2})\.json$/;

const cloudUsageInjectable = getInjectable({
  id: "cloud-usage",
  instantiate: (di) => {
    const directory = di.inject(cloudUsageDirectoryInjectable);
    const join = di.inject(joinPathsInjectable);
    const state = di.inject(userPreferencesStateInjectable);
    const getClusterById = di.inject(getClusterByIdInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const logger = di.inject(loggerInjectionToken);
    const fileOf = (month: string) => join(directory, `${month}.json`);

    return new CloudUsage({
      preferences: () => readCloudPreferences(state.cloud),
      nodesOf: (clusterId) => Number(getClusterById(clusterId)?.metadata[ClusterMetadataKey.NODES_COUNT] ?? 0) || 0,
      store: {
        load: async (month) => {
          try {
            return JSON.parse(await readFile(fileOf(month), "utf8")) as unknown;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              return undefined;
            }

            throw error;
          }
        },
        save: async (month, usage) => {
          await mkdir(directory, { recursive: true });

          // Written aside and renamed, so that a crash never leaves half a file.
          const file = fileOf(month);

          await writeFile(`${file}.tmp`, JSON.stringify(usage), "utf8");
          await rename(`${file}.tmp`, file);
        },
        removeBefore: async (month) => {
          const names = await readdir(directory).catch(() => [] as string[]);

          for (const name of names) {
            const match = monthFile.exec(name);

            if (match && match[1] < month) {
              await rm(join(directory, name), { force: true });
            }
          }
        },
      },
      now: () => Date.now(),
      notify: (text, level) => send(cloudNoticeChannel, { text, level }),
      publish: (usage) => send(cloudUsageStateChannel, usage),
      logWarn: (message) => logger.warn(message),
    });
  },
});

export default cloudUsageInjectable;
