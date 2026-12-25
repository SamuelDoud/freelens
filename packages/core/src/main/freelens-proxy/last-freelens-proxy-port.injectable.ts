/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { prefixedLoggerInjectable } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import joinPathsInjectable from "../../common/path/join-paths.injectable";
import { buildVersionInitializable } from "../../features/vars/build-version/common/token";
import readFileInjectable from "../fs/read-file.injectable";
import writeFileInjectable from "../fs/write-file.injectable";

export interface LastFreelensProxyPort {
  /**
   * The port of the last run, or `undefined` when there is none, or when it was
   * a run of another version, whose files in the caches are of no use anymore.
   */
  get: () => Promise<number | undefined>;
  set: (port: number) => Promise<void>;
}

/**
 * The port the proxy listened on in the last run, kept in the user data.
 *
 * It is part of the address of every page of the renderer, and Chromium keys
 * the HTTP cache and the code cache by that address, so the files of the
 * renderer are found there again only when the proxy listens on the same port.
 */
const lastFreelensProxyPortInjectable = getInjectable({
  id: "last-freelens-proxy-port",

  instantiate: (di): LastFreelensProxyPort => {
    const readFile = di.inject(readFileInjectable);
    const writeFile = di.inject(writeFileInjectable);
    const logger = di.inject(prefixedLoggerInjectable, "FREELENS-PROXY");
    const version = di.inject(buildVersionInitializable.stateToken);
    const filePath = di.inject(joinPathsInjectable)(di.inject(directoryForUserDataInjectable), "freelens-proxy-port");

    return {
      get: async () => {
        try {
          const [port, portVersion] = (await readFile(filePath)).trim().split(" ");

          return portVersion === version && /^\d{4,5}$/.test(port) ? Number(port) : undefined;
        } catch {
          return undefined; // Not written yet.
        }
      },

      set: async (port) => {
        try {
          await writeFile(filePath, `${port} ${version}\n`);
        } catch (error) {
          // The next run then takes another port, as the first one does.
          logger.warn(`cannot write ${filePath}: ${error}`);
        }
      },
    };
  },
});

export default lastFreelensProxyPortInjectable;
