/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { enlistMessageChannelListenerInjectionToken, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { disposer, isPromiseLike } from "@freelensapp/utilities";
import { getInjectable } from "@ogre-tools/injectable";
import { isEqual, kebabCase } from "es-toolkit";
import { reaction } from "mobx";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import getBasenameOfPathInjectable from "../../../common/path/get-basename.injectable";
import getConfigurationFileModelInjectable from "../../../main/get-configuration-file-model/get-configuration-file-model.injectable";
import { persistentStorageIpcChannelPrefixesInjectionToken } from "../common/channel-prefix";
import { moveConfigFileAside, recoverCorruptedConfigFile } from "./recover-corrupted-config-file";
import { persistStateToConfigInjectionToken } from "./save-to-file";
import unreadableStoreNoticesInjectable from "./unreadable-store-notices.injectable";

import type { MessageChannel } from "@freelensapp/messaging";

import type Config from "conf";
import type { Options } from "conf";

import type { PersistentStorage, PersistentStorageParams } from "../common/storage";
import type { ConfigFileRecovery } from "./recover-corrupted-config-file";

export interface PersistentStorageSyncOptions {
  /**
   * The name the sync channels of the storage carry after their prefix. The
   * path of the file when not given, which is what an extension store gets.
   */
  readonly syncChannelName?: string;

  /**
   * Called with the path of the file once the state is loaded and the storage
   * listens on its sync channel, on every load.
   */
  readonly onLoaded?: (filePath: string) => void;

  /**
   * Whether to move a file that cannot be the store aside before opening it,
   * such as one that is not valid JSON, and to tell the user once the
   * application is up. Core stores use this so one damaged file cannot abort
   * startup; extension stores keep conf's failure behavior.
   */
  readonly recoverCorruptedFile?: boolean;
}

export type CreatePersistentStorage = <T extends object>(
  params: PersistentStorageParams<T>,
  syncOptions?: PersistentStorageSyncOptions,
) => PersistentStorage;

const createPersistentStorageInjectable = getInjectable({
  id: "create-persistent-storage",
  instantiate: (di): CreatePersistentStorage => {
    const directoryForUserData = di.inject(directoryForUserDataInjectable);
    const getConfigurationFileModel = di.inject(getConfigurationFileModelInjectable);
    const logger = di.inject(loggerInjectionToken);
    const getBasenameOfPath = di.inject(getBasenameOfPathInjectable);
    const ipcChannelPrefixes = di.inject(persistentStorageIpcChannelPrefixesInjectionToken);
    const persistStateToConfig = di.inject(persistStateToConfigInjectionToken);
    const enlistMessageChannelListener = di.inject(enlistMessageChannelListenerInjectionToken);
    const sendMessageToChannel = di.inject(sendMessageToChannelInjectionToken);
    const unreadableStoreNotices = di.inject(unreadableStoreNoticesInjectable);

    const reportRecovery = (displayName: string, recovery: ConfigFileRecovery) => {
      const { filePath, reason } = recovery;

      if ("error" in recovery) {
        logger.error(
          `[${displayName}]: corrupted configuration file ${filePath} could not be moved aside`,
          recovery.error,
        );

        // Names the file, for the message of a failed start. conf would name none, or accept the file and overwrite it.
        throw new Error(`Freelens could not read ${filePath} (${reason}) and could not move it aside`, {
          cause: recovery.error,
        });
      }

      logger.warn(
        `[${displayName}]: corrupted configuration file ${filePath} (${reason}) was moved to ${recovery.backupPath}; loading defaults`,
      );
      unreadableStoreNotices.push(recovery);
    };

    return <T extends object>(
      rawParams: PersistentStorageParams<T>,
      { syncChannelName, onLoaded, recoverCorruptedFile = false }: PersistentStorageSyncOptions = {},
    ) => {
      const {
        fromStore,
        toJSON,
        syncOptions,
        migrations,
        defaults,
        storedTypes,
        cwd = directoryForUserData,
        ...params
      } = rawParams;
      const displayName = kebabCase(params.configName).toUpperCase();
      let stopCurrentSync: (() => void) | undefined;

      const stopSyncing = () => {
        stopCurrentSync?.();
        stopCurrentSync = undefined;
      };

      const loadAndStartSyncing = () => {
        // A second sync on the same state would send back every change the
        // first one receives, which the other process sends back again.
        stopSyncing();

        logger.info(`[${displayName}]: LOADING ...`);

        const createConfig = () =>
          getConfigurationFileModel<T & Record<string, unknown>>({
            projectName: "lens",
            cwd,
            migrations: migrations as Options<T & Record<string, unknown>>["migrations"],
            defaults: defaults as Options<T & Record<string, unknown>>["defaults"],
            ...params,
          }) as Config<T>;
        let config: Config<T>;

        if (recoverCorruptedFile) {
          const recovery = recoverCorruptedConfigFile({ cwd, storedTypes, ...params });

          if (recovery) {
            reportRecovery(displayName, recovery);
          }

          try {
            config = createConfig();
          } catch (error) {
            const recovery = moveConfigFileAside({ cwd, ...params }, String(error));

            if (!recovery) {
              throw error;
            }

            reportRecovery(displayName, recovery);
            config = createConfig();
          }
        } else {
          config = createConfig();
        }

        const res = fromStore(config.store);

        if (isPromiseLike(res)) {
          logger.error(
            `${displayName} extends BaseStore<T>'s fromStore method returns a Promise or promise-like object. This is an error and must be fixed.`,
          );
        }

        logger.info(`[${displayName}]: LOADED from ${config.path}`);

        const syncDisposers = disposer();
        const channelName = syncChannelName ?? config.path;
        const sendChannel: MessageChannel<T> = {
          id: `${ipcChannelPrefixes.remote}:${channelName}`,
        };
        const receiveChannel: MessageChannel<T> = {
          id: `${ipcChannelPrefixes.local}:${channelName}`,
        };
        const name = getBasenameOfPath(config.path);

        // Main applies what a frame sends and syncs it back to every frame, the
        // sender included, which finds it equal and applies nothing.
        syncDisposers.push(
          reaction(
            () => toJSON(),
            (model) => {
              persistStateToConfig(config, model);
              sendMessageToChannel(sendChannel, model);
            },
            syncOptions,
          ),
          enlistMessageChannelListener({
            id: "persistent-storage-sync",
            channel: receiveChannel,
            handler: (model) => {
              logger.silly(`[${displayName}]: syncing ${name}`, { model });

              // todo: use "resourceVersion" if merge required (to avoid equality checks => better performance)
              if (!isEqual(toJSON(), model)) {
                fromStore(model);
              }
            },
          }),
        );

        stopCurrentSync = () => syncDisposers();

        onLoaded?.(config.path);
      };

      return {
        loadAndStartSyncing,
        stopSyncing,
      };
    };
  },
});

export default createPersistentStorageInjectable;
