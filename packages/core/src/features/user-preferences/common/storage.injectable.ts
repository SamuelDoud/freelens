/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { prefixedLoggerInjectable } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { action } from "mobx";
import { toJS } from "../../../common/utils";
import storeMigrationVersionInjectable from "../../../common/vars/store-migration-version.injectable";
import { createCorePersistentStorageInjectionToken } from "../../persistent-storage/common/core-storage";
import persistentStorageMigrationsInjectable from "../../persistent-storage/common/migrations.injectable";
import { migrateLegacyThemePreferences } from "./migrate-legacy-theme-preferences";
import { userPreferencesMigrationInjectionToken } from "./migrations-token";
import userPreferenceDescriptorsInjectable from "./preference-descriptors.injectable";
import userPreferencesStateInjectable from "./state.injectable";

import type { UserPreferencesModel } from "./preferences-helpers";

export interface UserStoreModel {
  preferences: UserPreferencesModel;
}

const userPreferencesPersistentStorageInjectable = getInjectable({
  id: "user-preferences-persistent-storage",
  instantiate: (di) => {
    const createPersistentStorage = di.inject(createCorePersistentStorageInjectionToken);
    const logger = di.inject(prefixedLoggerInjectable, "USER-PREFERENCES");
    const descriptors = di.inject(userPreferenceDescriptorsInjectable);
    const state = di.inject(userPreferencesStateInjectable);

    return createPersistentStorage<UserStoreModel>({
      configName: "lens-user-store",
      storedTypes: { preferences: "object" },
      projectVersion: di.inject(storeMigrationVersionInjectable),
      migrations: di.inject(persistentStorageMigrationsInjectable, userPreferencesMigrationInjectionToken),
      fromStore: action(({ preferences: storedPreferences = {} }) => {
        logger.debug("fromStore()", { preferences: storedPreferences });

        const preferences = migrateLegacyThemePreferences(storedPreferences);

        state.allowErrorReporting = descriptors.allowErrorReporting.fromStore(preferences.allowErrorReporting);
        state.allowUntrustedCAs = descriptors.allowUntrustedCAs.fromStore(preferences.allowUntrustedCAs);
        state.theme = descriptors.theme.fromStore(preferences.theme);
        state.themeVariant = descriptors.themeVariant.fromStore(preferences.themeVariant);
        state.accentColorDark = descriptors.accentColorDark.fromStore(preferences.accentColorDark);
        state.accentColorLight = descriptors.accentColorLight.fromStore(preferences.accentColorLight);
        state.overviewStyle = descriptors.overviewStyle.fromStore(preferences.overviewStyle);
        state.zoom = descriptors.zoom.fromStore(preferences.zoom);
        state.downloadBinariesPath = descriptors.downloadBinariesPath.fromStore(preferences.downloadBinariesPath);
        state.downloadKubectlBinaries = descriptors.downloadKubectlBinaries.fromStore(
          preferences.downloadKubectlBinaries,
        );
        state.downloadMirror = descriptors.downloadMirror.fromStore(preferences.downloadMirror);
        state.downloadCustomMirror = descriptors.downloadCustomMirror.fromStore(preferences.downloadCustomMirror);
        state.editorConfiguration = descriptors.editorConfiguration.fromStore(preferences.editorConfiguration);
        state.extensionRegistryUrl = descriptors.extensionRegistryUrl.fromStore(preferences.extensionRegistryUrl);
        state.marketplaceIndexUrl = descriptors.marketplaceIndexUrl.fromStore(preferences.marketplaceIndexUrl);
        state.helmBinariesPath = descriptors.helmBinariesPath.fromStore(preferences.helmBinariesPath);
        state.helmServerSide = descriptors.helmServerSide.fromStore(preferences.helmServerSide);
        state.hiddenTableColumns = descriptors.hiddenTableColumns.fromStore(preferences.hiddenTableColumns);
        state.httpsProxy = descriptors.httpsProxy.fromStore(preferences.httpsProxy);
        state.kubectlBinariesPath = descriptors.kubectlBinariesPath.fromStore(preferences.kubectlBinariesPath);
        state.localeTimezone = descriptors.localeTimezone.fromStore(preferences.localeTimezone);
        state.openAtLogin = descriptors.openAtLogin.fromStore(preferences.openAtLogin);
        state.showTrayIcon = descriptors.showTrayIcon.fromStore(preferences.showTrayIcon);
        state.hotbarAutoHide = descriptors.hotbarAutoHide.fromStore(preferences.hotbarAutoHide);
        state.hotbarCollapsed = descriptors.hotbarCollapsed.fromStore(preferences.hotbarCollapsed);
        state.persistentSearch = descriptors.persistentSearch.fromStore(preferences.persistentSearch);
        state.savedSearches = descriptors.savedSearches.fromStore(preferences.savedSearches);
        state.aiChat = descriptors.aiChat.fromStore(preferences.aiChat);
        state.clusterChecks = descriptors.clusterChecks.fromStore(preferences.clusterChecks);
        state.changeRecords = descriptors.changeRecords.fromStore(preferences.changeRecords);
        state.visualizations = descriptors.visualizations.fromStore(preferences.visualizations);
        state.logViewerPreferences = descriptors.logViewerPreferences.fromStore(preferences.logViewerPreferences);
        state.shell = descriptors.shell.fromStore(preferences.shell);
        state.syncKubeconfigEntries = descriptors.syncKubeconfigEntries.fromStore(preferences.syncKubeconfigEntries);
        state.terminalConfig = descriptors.terminalConfig.fromStore(preferences.terminalConfig);
        state.terminalCopyOnSelect = descriptors.terminalCopyOnSelect.fromStore(preferences.terminalCopyOnSelect);
        state.rowsService = descriptors.rowsService.fromStore(preferences.rowsService);
        state.rowClickAction = descriptors.rowClickAction.fromStore(preferences.rowClickAction);
        state.unloadHiddenClusters = descriptors.unloadHiddenClusters.fromStore(preferences.unloadHiddenClusters);
        state.processPerCluster = descriptors.processPerCluster.fromStore(preferences.processPerCluster);
        state.offerCrashReports = descriptors.offerCrashReports.fromStore(preferences.offerCrashReports);
        state.checkForNewVersions = descriptors.checkForNewVersions.fromStore(preferences.checkForNewVersions);
        state.appearance = descriptors.appearance.fromStore(preferences.appearance);
        state.multiviews = descriptors.multiviews.fromStore(preferences.multiviews);
        state.terminalTheme = descriptors.terminalTheme.fromStore(preferences.terminalTheme);
        state.terminalThemeVariant = descriptors.terminalThemeVariant.fromStore(preferences.terminalThemeVariant);
        state.clusterPageMenuOrder = descriptors.clusterPageMenuOrder.fromStore(preferences.clusterPageMenuOrder);
      }),
      toJSON: () =>
        toJS({
          preferences: {
            allowErrorReporting: descriptors.allowErrorReporting.toStore(state.allowErrorReporting),
            allowUntrustedCAs: descriptors.allowUntrustedCAs.toStore(state.allowUntrustedCAs),
            theme: descriptors.theme.toStore(state.theme),
            themeVariant: descriptors.themeVariant.toStore(state.themeVariant),
            accentColorDark: descriptors.accentColorDark.toStore(state.accentColorDark),
            accentColorLight: descriptors.accentColorLight.toStore(state.accentColorLight),
            overviewStyle: descriptors.overviewStyle.toStore(state.overviewStyle),
            zoom: descriptors.zoom.toStore(state.zoom),
            downloadBinariesPath: descriptors.downloadBinariesPath.toStore(state.downloadBinariesPath),
            downloadKubectlBinaries: descriptors.downloadKubectlBinaries.toStore(state.downloadKubectlBinaries),
            downloadMirror: descriptors.downloadMirror.toStore(state.downloadMirror),
            downloadCustomMirror: descriptors.downloadCustomMirror.toStore(state.downloadCustomMirror),
            editorConfiguration: descriptors.editorConfiguration.toStore(state.editorConfiguration),
            extensionRegistryUrl: descriptors.extensionRegistryUrl.toStore(state.extensionRegistryUrl),
            marketplaceIndexUrl: descriptors.marketplaceIndexUrl.toStore(state.marketplaceIndexUrl),
            helmBinariesPath: descriptors.helmBinariesPath.toStore(state.helmBinariesPath),
            helmServerSide: descriptors.helmServerSide.toStore(state.helmServerSide),
            hiddenTableColumns: descriptors.hiddenTableColumns.toStore(state.hiddenTableColumns),
            httpsProxy: descriptors.httpsProxy.toStore(state.httpsProxy),
            kubectlBinariesPath: descriptors.kubectlBinariesPath.toStore(state.kubectlBinariesPath),
            localeTimezone: descriptors.localeTimezone.toStore(state.localeTimezone),
            openAtLogin: descriptors.openAtLogin.toStore(state.openAtLogin),
            showTrayIcon: descriptors.showTrayIcon.toStore(state.showTrayIcon),
            hotbarAutoHide: descriptors.hotbarAutoHide.toStore(state.hotbarAutoHide),
            hotbarCollapsed: descriptors.hotbarCollapsed.toStore(state.hotbarCollapsed),
            persistentSearch: descriptors.persistentSearch.toStore(state.persistentSearch),
            savedSearches: descriptors.savedSearches.toStore(state.savedSearches),
            aiChat: descriptors.aiChat.toStore(state.aiChat),
            clusterChecks: descriptors.clusterChecks.toStore(state.clusterChecks),
            changeRecords: descriptors.changeRecords.toStore(state.changeRecords),
            visualizations: descriptors.visualizations.toStore(state.visualizations),
            logViewerPreferences: descriptors.logViewerPreferences.toStore(state.logViewerPreferences),
            shell: descriptors.shell.toStore(state.shell),
            syncKubeconfigEntries: descriptors.syncKubeconfigEntries.toStore(state.syncKubeconfigEntries),
            terminalConfig: descriptors.terminalConfig.toStore(state.terminalConfig),
            terminalCopyOnSelect: descriptors.terminalCopyOnSelect.toStore(state.terminalCopyOnSelect),
            rowsService: descriptors.rowsService.toStore(state.rowsService),
            rowClickAction: descriptors.rowClickAction.toStore(state.rowClickAction),
            unloadHiddenClusters: descriptors.unloadHiddenClusters.toStore(state.unloadHiddenClusters),
            processPerCluster: descriptors.processPerCluster.toStore(state.processPerCluster),
            offerCrashReports: descriptors.offerCrashReports.toStore(state.offerCrashReports),
            checkForNewVersions: descriptors.checkForNewVersions.toStore(state.checkForNewVersions),
            appearance: descriptors.appearance.toStore(state.appearance),
            multiviews: descriptors.multiviews.toStore(state.multiviews),
            terminalTheme: descriptors.terminalTheme.toStore(state.terminalTheme),
            terminalThemeVariant: descriptors.terminalThemeVariant.toStore(state.terminalThemeVariant),
            clusterPageMenuOrder: descriptors.clusterPageMenuOrder.toStore(state.clusterPageMenuOrder),
          },
        }),
    });
  },
});

export default userPreferencesPersistentStorageInjectable;
