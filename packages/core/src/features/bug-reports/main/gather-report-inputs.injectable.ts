/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { homedir, release, userInfo } from "node:os";
import { join } from "node:path";
import { getInjectable } from "@ogre-tools/injectable";
import directoryForLogsInjectable from "../../../common/app-paths/directory-for-logs.injectable";
import mainExtensionsInjectable from "../../../extensions/main-extensions.injectable";
import clustersInjectable from "../../cluster/storage/common/clusters.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { buildVersionInitializable } from "../../vars/build-version/common/token";
import crashStoreInjectable from "./crash-store.injectable";
import { readLastLines } from "./log-tail";

import type { ReportInputs } from "../common/build-report";

const logLines = 200;

const currentUserName = () => {
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
};

/** Collects what a report may hold, before the user's choices: nothing here leaves on its own. */
const gatherReportInputsInjectable = getInjectable({
  id: "bug-reports-gather-inputs",
  instantiate: (di) => {
    const buildVersion = di.inject(buildVersionInitializable.stateToken);
    const preferences = di.inject(userPreferencesStateInjectable);
    const clusters = di.inject(clustersInjectable);
    const extensions = di.inject(mainExtensionsInjectable);
    const store = di.inject(crashStoreInjectable);
    const logs = di.inject(directoryForLogsInjectable);

    // Read defensively: a report is most needed when something is not as it should be
    const features = () => {
      const { aiChat, clusterChecks, cloud } = preferences;

      return {
        aiChatProvider: aiChat?.defaultProvider,
        checkModelClusters: Object.values(aiChat?.checkModel?.clusters ?? {}).filter(Boolean).length,
        backgroundChecks: clusterChecks?.background,
        cloud: cloud?.enabled
          ? Object.entries(cloud.clouds ?? {})
              .filter(([, on]) => on)
              .map(([id]) => id)
          : [],
        rowsService: preferences.rowsService,
        processPerCluster: preferences.processPerCluster,
        unloadHiddenClusters: preferences.unloadHiddenClusters,
        clusters: clusters.get().length,
        freelensServerClusters: clusters.get().filter((cluster) => cluster.preferences.useFreelensServer).length,
        extensions: extensions.get().map((extension) => `${extension.name}@${extension.version}`),
      };
    };

    return async (crashId?: string): Promise<ReportInputs> => {
      const crash = crashId ? await store.get(crashId) : undefined;
      const knownClusters = clusters.get();

      return {
        app: {
          version: buildVersion,
          electron: process.versions.electron ?? "",
          chrome: process.versions.chrome ?? "",
          node: process.versions.node,
          os: process.platform,
          osRelease: release(),
          arch: process.arch,
        },
        features: features(),
        crash,
        recentErrors: store.recentErrors,
        mainLog: await readLastLines(join(logs, "lens.log"), logLines),
        frameLog:
          crash?.process === "cluster-frame" && crash.clusterId
            ? await readLastLines(join(logs, `lens-renderer-cluster-${crash.clusterId}-frame.log`), logLines)
            : [],
        identifiers: {
          clusterNames: knownClusters.flatMap((cluster) => [cluster.id, cluster.name.get(), cluster.contextName.get()]),
          paths: [...new Set(knownClusters.map((cluster) => cluster.kubeConfigPath.get()))],
          homeDirectory: homedir(),
          userName: currentUserName(),
        },
      };
    };
  },
});

export default gatherReportInputsInjectable;
