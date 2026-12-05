/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import fsInjectable from "../../../common/fs/fs.injectable";
import { recoverUnreadableStoreInjectionToken } from "../common/recover-unreadable-store";
import unreadableStoreNoticesInjectable from "./unreadable-store-notices.injectable";

import type { RecoverUnreadableStore } from "../common/recover-unreadable-store";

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
  injectionToken: recoverUnreadableStoreInjectionToken,
});

export default recoverUnreadableStoreInjectable;
