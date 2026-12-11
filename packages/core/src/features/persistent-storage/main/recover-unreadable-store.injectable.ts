/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import fsInjectable from "../../../main/fs/fs.injectable";
import unreadableStoreNoticesInjectable from "./unreadable-store-notices.injectable";

/**
 * Sets a settings file that cannot be used aside, so that the store can start
 * from its defaults, and returns where the file went.
 *
 * Throws when the file cannot be set aside.
 */
export type RecoverUnreadableStore = (filePath: string, reason: string) => string;

const timestampForFileName = (date: Date) =>
  date
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "");

const recoverUnreadableStoreInjectable = getInjectable({
  id: "recover-unreadable-store",
  instantiate: (di): RecoverUnreadableStore => {
    const { renameSync } = di.inject(fsInjectable);
    const notices = di.inject(unreadableStoreNoticesInjectable);
    const logger = di.inject(loggerInjectionToken);

    return (filePath, reason) => {
      const backupPath = `${filePath}.corrupt-${timestampForFileName(new Date())}`;

      try {
        renameSync(filePath, backupPath);
      } catch (error) {
        throw new Error(
          `Freelens could not read ${filePath} (${reason}) and could not move it aside: ${String(error)}`,
        );
      }

      logger.error(`[PERSISTENT-STORAGE]: ${filePath} is unreadable (${reason}); kept as ${backupPath}`);
      notices.push({ filePath, backupPath, reason });

      return backupPath;
    };
  },
});

export default recoverUnreadableStoreInjectable;
