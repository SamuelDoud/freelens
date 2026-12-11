/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { merge } from "es-toolkit/compat";
import { observable } from "mobx";
import kubeDirectoryPathInjectable from "../../../common/os/kube-directory-path.injectable";
import { defaultThemePreference, defaultThemeVariantPreference } from "../../../common/vars";
import currentTimezoneInjectable from "../../../common/vars/current-timezone.injectable";
import isDevelopmentInjectable from "../../../common/vars/is-development.injectable";
import { readSavedSearches } from "../../advanced-search/common/saved-searches";
import { readAiChatPreferences } from "../../ai-chat/common/preferences";
import { readAppearance, storeAppearance } from "../../appearance/common/appearance";
import { readChangeRecordsPreferences } from "../../change-records/common/preferences";
import { readCloudPreferences, storeCloudPreferences } from "../../cloud/common/preferences";
import { readClusterChecksPreferences } from "../../cluster-checks/common/preferences";
import { readMultiViews } from "../../multiview/common/multiview";
import { readVisualizationPreferences, storeVisualizationPreferences } from "../../visualizations/common/preferences";
import { defaultZoom, isZoomStep } from "../../zoom/common/zoom-steps";
import {
  ClusterPageMenuOrder,
  clampMaxCombinedLogsPods,
  defaultEditorConfig,
  defaultExtensionRegistryUrlLocation,
  defaultLogViewerPreferences,
  defaultOverviewStylePreference,
  defaultPackageMirror,
  defaultTerminalConfig,
  getPreferenceDescriptor,
  packageMirrors,
} from "./preferences-helpers";

import type { ObservableMap } from "mobx";

import type { SavedSearch } from "../../advanced-search/common/conditions";
import type { AiChatPreferences } from "../../ai-chat/common/preferences";
import type { AppearancePreferences } from "../../appearance/common/appearance";
import type { ChangeRecordsPreferences } from "../../change-records/common/preferences";
import type { CloudPreferences } from "../../cloud/common/preferences";
import type { ClusterChecksPreferences } from "../../cluster-checks/common/preferences";
import type { MultiView } from "../../multiview/common/multiview";
import type { VisualizationPreferences } from "../../visualizations/common/preferences";
import type {
  EditorConfiguration,
  ExtensionRegistry,
  KubeconfigSyncEntry,
  KubeconfigSyncValue,
  LogViewerPreferences,
  OverviewStylePreference,
  PreferenceDescription,
  StoredExtensionRegistry,
  TerminalConfig,
  TerminalThemeVariantPreference,
  ThemeVariantPreference,
} from "./preferences-helpers";

// Written out rather than derived from the injectable: the user preferences
// state reaches the extension API through `ItemListLayout`, and a type derived
// through `instantiate` would make the published declaration import the DI
// library. `instantiate` is annotated with it, so the two cannot drift apart.
/** What a plain click on a row of a resource list does: open its details under it, or in the side panel. */
export type RowClickAction = "expand" | "drawer";

export type PreferenceDescriptors = {
  readonly httpsProxy: PreferenceDescription<string | undefined>;
  readonly shell: PreferenceDescription<string | undefined>;
  readonly theme: PreferenceDescription<string>;
  readonly themeVariant: PreferenceDescription<ThemeVariantPreference>;
  readonly accentColorDark: PreferenceDescription<string | undefined>;
  readonly accentColorLight: PreferenceDescription<string | undefined>;
  readonly overviewStyle: PreferenceDescription<OverviewStylePreference>;
  readonly zoom: PreferenceDescription<number>;
  readonly terminalTheme: PreferenceDescription<string>;
  readonly terminalThemeVariant: PreferenceDescription<TerminalThemeVariantPreference>;
  readonly localeTimezone: PreferenceDescription<string>;
  readonly allowUntrustedCAs: PreferenceDescription<boolean>;
  readonly allowErrorReporting: PreferenceDescription<boolean>;
  readonly downloadMirror: PreferenceDescription<string>;
  readonly downloadCustomMirror: PreferenceDescription<string>;
  readonly downloadKubectlBinaries: PreferenceDescription<boolean>;
  readonly downloadBinariesPath: PreferenceDescription<string | undefined>;
  readonly kubectlBinariesPath: PreferenceDescription<string | undefined>;
  readonly helmBinariesPath: PreferenceDescription<string | undefined>;
  readonly helmServerSide: PreferenceDescription<boolean>;
  readonly openAtLogin: PreferenceDescription<boolean>;
  readonly showTrayIcon: PreferenceDescription<boolean>;
  readonly hotbarAutoHide: PreferenceDescription<boolean>;
  readonly hotbarCollapsed: PreferenceDescription<boolean>;
  readonly persistentSearch: PreferenceDescription<boolean>;
  readonly savedSearches: PreferenceDescription<SavedSearch[], SavedSearch[]>;
  readonly aiChat: PreferenceDescription<unknown, AiChatPreferences>;
  readonly clusterChecks: PreferenceDescription<unknown, ClusterChecksPreferences>;
  readonly changeRecords: PreferenceDescription<unknown, ChangeRecordsPreferences>;
  readonly visualizations: PreferenceDescription<unknown, VisualizationPreferences>;
  readonly cloud: PreferenceDescription<unknown, CloudPreferences>;
  readonly logViewerPreferences: PreferenceDescription<Partial<LogViewerPreferences>, LogViewerPreferences>;
  readonly terminalCopyOnSelect: PreferenceDescription<boolean>;
  readonly rowsService: PreferenceDescription<boolean | undefined, boolean>;
  readonly rowClickAction: PreferenceDescription<RowClickAction | undefined, RowClickAction>;
  readonly unloadHiddenClusters: PreferenceDescription<boolean | undefined, boolean>;
  readonly processPerCluster: PreferenceDescription<boolean | undefined, boolean>;
  readonly offerCrashReports: PreferenceDescription<boolean | undefined, boolean>;
  readonly checkForNewVersions: PreferenceDescription<boolean | undefined, boolean>;
  readonly appearance: PreferenceDescription<Partial<AppearancePreferences> | undefined, AppearancePreferences>;
  readonly multiviews: PreferenceDescription<MultiView[] | undefined, MultiView[]>;
  readonly hiddenTableColumns: PreferenceDescription<[string, string[]][], Map<string, Set<string>>>;
  readonly syncKubeconfigEntries: PreferenceDescription<
    KubeconfigSyncEntry[],
    ObservableMap<string, KubeconfigSyncValue>
  >;
  readonly editorConfiguration: PreferenceDescription<Partial<EditorConfiguration>, EditorConfiguration>;
  readonly terminalConfig: PreferenceDescription<Partial<TerminalConfig>, TerminalConfig>;
  readonly extensionRegistryUrl: PreferenceDescription<StoredExtensionRegistry, ExtensionRegistry>;
  readonly marketplaceIndexUrl: PreferenceDescription<string | undefined>;
  readonly clusterPageMenuOrder: PreferenceDescription<ClusterPageMenuOrder | undefined>;
};

const userPreferenceDescriptorsInjectable = getInjectable({
  id: "user-preference-descriptors",
  instantiate: (di): PreferenceDescriptors => {
    const currentTimezone = di.inject(currentTimezoneInjectable);
    const mainKubeFolderPath = di.inject(kubeDirectoryPathInjectable);
    const isDevelopment = di.inject(isDevelopmentInjectable);

    return {
      httpsProxy: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      shell: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      theme: getPreferenceDescriptor<string>({
        fromStore: (val) => val || defaultThemePreference,
        toStore: (val) => (!val || val === defaultThemePreference ? undefined : val),
      }),
      themeVariant: getPreferenceDescriptor<ThemeVariantPreference>({
        fromStore: (val) => (val === "dark" || val === "light" ? val : defaultThemeVariantPreference),
        toStore: (val) => (val === "dark" || val === "light" ? val : undefined),
      }),
      accentColorDark: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      accentColorLight: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      overviewStyle: getPreferenceDescriptor<OverviewStylePreference>({
        fromStore: (val) => (val === "cards" ? val : defaultOverviewStylePreference),
        toStore: (val) => (val === "cards" ? val : undefined),
      }),
      zoom: getPreferenceDescriptor<number>({
        fromStore: (val) => (isZoomStep(val) ? val : defaultZoom),
        toStore: (val) => (isZoomStep(val) && val !== defaultZoom ? val : undefined),
      }),
      terminalTheme: getPreferenceDescriptor<string>({
        fromStore: (val) => val || "",
        toStore: (val) => val || undefined,
      }),
      terminalThemeVariant: getPreferenceDescriptor<TerminalThemeVariantPreference>({
        fromStore: (val) => (val === "light" ? "light" : "dark"),
        toStore: (val) => (val === "light" ? val : undefined),
      }),
      localeTimezone: getPreferenceDescriptor<string>({
        fromStore: (val) => val || currentTimezone,
        toStore: (val) => (!val || val === currentTimezone ? undefined : val),
      }),
      allowUntrustedCAs: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      allowErrorReporting: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : val),
      }),
      downloadMirror: getPreferenceDescriptor<string>({
        fromStore: (val) => (!val || !packageMirrors.has(val) ? defaultPackageMirror : val),
        toStore: (val) => (val === defaultPackageMirror ? undefined : val),
      }),
      downloadCustomMirror: getPreferenceDescriptor<string>({
        fromStore: (val) => val || "",
        toStore: (val) => val || undefined,
      }),
      downloadKubectlBinaries: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : val),
      }),
      downloadBinariesPath: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      kubectlBinariesPath: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      helmBinariesPath: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val || undefined,
      }),
      helmServerSide: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : val),
      }),
      openAtLogin: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      showTrayIcon: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : val),
      }),
      hotbarAutoHide: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      hotbarCollapsed: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      persistentSearch: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      savedSearches: getPreferenceDescriptor<SavedSearch[], SavedSearch[]>({
        fromStore: (val) => readSavedSearches(val),
        toStore: (val) => (val.length ? [...val] : undefined),
      }),
      aiChat: getPreferenceDescriptor<unknown, AiChatPreferences>({
        fromStore: (val) => readAiChatPreferences(val),
        toStore: (val) => val,
      }),
      clusterChecks: getPreferenceDescriptor<unknown, ClusterChecksPreferences>({
        fromStore: (val) => readClusterChecksPreferences(val),
        toStore: (val) => ({
          background: val.background,
          disabled: [...val.disabled],
          cleared: { ...val.cleared },
          ...(val.gpuIdle ? { gpuIdle: { ...val.gpuIdle } } : {}),
        }),
      }),
      visualizations: getPreferenceDescriptor<unknown, VisualizationPreferences>({
        fromStore: readVisualizationPreferences,
        toStore: storeVisualizationPreferences,
      }),
      cloud: getPreferenceDescriptor<unknown, CloudPreferences>({
        fromStore: readCloudPreferences,
        toStore: storeCloudPreferences,
      }),
      changeRecords: getPreferenceDescriptor<unknown, ChangeRecordsPreferences>({
        fromStore: (val) => readChangeRecordsPreferences(val),
        toStore: (val) => (Object.keys(val.clusters).length ? { clusters: { ...val.clusters } } : undefined),
      }),
      logViewerPreferences: getPreferenceDescriptor<Partial<LogViewerPreferences>, LogViewerPreferences>({
        fromStore: (val) => ({
          ...defaultLogViewerPreferences,
          ...val,
          maxCombinedLogsPods: clampMaxCombinedLogsPods(val?.maxCombinedLogsPods),
        }),
        toStore: (val) => {
          const clampedValue: LogViewerPreferences = {
            ...val,
            maxCombinedLogsPods: clampMaxCombinedLogsPods(val.maxCombinedLogsPods),
          };
          const storedValue: Partial<LogViewerPreferences> = {};

          for (const key of Object.keys(defaultLogViewerPreferences) as (keyof LogViewerPreferences)[]) {
            if (clampedValue[key] !== defaultLogViewerPreferences[key]) {
              (storedValue as Record<string, unknown>)[key] = clampedValue[key];
            }
          }

          return Object.keys(storedValue).length > 0 ? storedValue : undefined;
        },
      }),
      appearance: getPreferenceDescriptor<Partial<AppearancePreferences> | undefined, AppearancePreferences>({
        fromStore: readAppearance,
        toStore: storeAppearance,
      }),
      multiviews: getPreferenceDescriptor<MultiView[] | undefined, MultiView[]>({
        fromStore: readMultiViews,
        toStore: (value) =>
          value.length ? value.map((view) => ({ ...view, clusterIds: [...view.clusterIds] })) : undefined,
      }),
      rowClickAction: getPreferenceDescriptor<RowClickAction | undefined, RowClickAction>({
        fromStore: (val) => (val === "drawer" ? "drawer" : "expand"),
        toStore: (val) => (val === "expand" ? undefined : val),
      }),
      unloadHiddenClusters: getPreferenceDescriptor<boolean | undefined, boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : false),
      }),
      processPerCluster: getPreferenceDescriptor<boolean | undefined, boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : false),
      }),
      offerCrashReports: getPreferenceDescriptor<boolean | undefined, boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : false),
      }),
      checkForNewVersions: getPreferenceDescriptor<boolean | undefined, boolean>({
        fromStore: (val) => val ?? true,
        toStore: (val) => (val ? undefined : false),
      }),
      terminalCopyOnSelect: getPreferenceDescriptor<boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      rowsService: getPreferenceDescriptor<boolean | undefined, boolean>({
        fromStore: (val) => val ?? false,
        toStore: (val) => (!val ? undefined : val),
      }),
      hiddenTableColumns: getPreferenceDescriptor<[string, string[]][], Map<string, Set<string>>>({
        fromStore: (val = []) => new Map(val.map(([tableId, columnIds]) => [tableId, new Set(columnIds)])),
        toStore: (val) => {
          const res: [string, string[]][] = [];

          for (const [table, columns] of val) {
            if (columns.size) {
              res.push([table, Array.from(columns)]);
            }
          }

          return res.length ? res : undefined;
        },
      }),
      syncKubeconfigEntries: (() => {
        const map = observable.map<string, KubeconfigSyncValue>();
        // A development profile does not sync the developer's own ~/.kube
        // unless it is added explicitly, so a dev or test session stays
        // isolated from their real clusters.
        const defaultFilePaths = isDevelopment ? [] : [mainKubeFolderPath];

        return getPreferenceDescriptor<KubeconfigSyncEntry[], ObservableMap<string, KubeconfigSyncValue>>({
          fromStore: (val) => {
            const entries =
              val?.map(({ filePath, ...rest }) => [filePath, rest] as const) ??
              defaultFilePaths.map((filePath) => [filePath, {} as KubeconfigSyncValue] as const);
            const desired = new Map(entries);

            for (const key of Array.from(map.keys())) {
              if (!desired.has(key)) {
                map.delete(key);
              }
            }
            for (const [key, value] of desired) {
              map.set(key, value);
            }

            return map;
          },
          toStore: (val) =>
            val.size === defaultFilePaths.length && defaultFilePaths.every((filePath) => val.has(filePath))
              ? undefined
              : Array.from(val, ([filePath, rest]) => ({ filePath, ...rest })),
        });
      })(),
      editorConfiguration: getPreferenceDescriptor<Partial<EditorConfiguration>, EditorConfiguration>({
        fromStore: (val) => merge(defaultEditorConfig, val),
        toStore: (val) => val,
      }),
      terminalConfig: getPreferenceDescriptor<Partial<TerminalConfig>, TerminalConfig>({
        fromStore: (val) => merge(defaultTerminalConfig, val),
        toStore: (val) => val,
      }),
      // The URL is the setting: an empty one is the default registry. An older version chose the
      // location separately, so a stored `default` keeps the default even with a URL beside it, and
      // a stored `custom` without one falls back to it.
      extensionRegistryUrl: getPreferenceDescriptor<StoredExtensionRegistry, ExtensionRegistry>({
        fromStore: (val) =>
          val?.location === "custom" && val.customUrl?.trim()
            ? { location: "custom", customUrl: val.customUrl.trim() }
            : { location: defaultExtensionRegistryUrlLocation },
        toStore: (val) => (val.location === defaultExtensionRegistryUrlLocation ? undefined : val),
      }),
      marketplaceIndexUrl: getPreferenceDescriptor<string | undefined>({
        fromStore: (val) => val || undefined,
        toStore: (val) => val || undefined,
      }),
      clusterPageMenuOrder: getPreferenceDescriptor<ClusterPageMenuOrder | undefined>({
        fromStore: (val) => val,
        toStore: (val) => val,
      }),
    } as const;
  },
});

export default userPreferenceDescriptorsInjectable;
