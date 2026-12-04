/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import clusterFramesInjectable from "../../../common/cluster-frames.injectable";
import aiChatHostInjectable from "../../ai-chat/main/chat-host.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { SkillRefresher } from "./skill-refresher";
import { SkillsFolderWatcher } from "./skills-folder-watcher";
import skillsLibraryInjectable from "./skills-library.injectable";
import skillsServiceInjectable from "./skills-service.injectable";

/** How often the refresher looks for a generated skill that is due. */
const refreshCheckIntervalMs = 10 * 60 * 1000;

/** Watches the skills folder for edits made outside Freelens, and keeps generated skills current. */
const startSkillsInjectable = getInjectable({
  id: "start-skills",
  instantiate: (di) => ({
    run: () => {
      const service = di.inject(skillsServiceInjectable);
      const library = di.inject(skillsLibraryInjectable);
      const getClusterById = di.inject(getClusterByIdInjectable);
      const clusterFrames = di.inject(clusterFramesInjectable);
      const preferences = di.inject(userPreferencesStateInjectable);
      const host = di.inject(aiChatHostInjectable);
      const logger = di.inject(loggerInjectionToken);
      let folder = library.directory;
      const watcher: SkillsFolderWatcher = new SkillsFolderWatcher(
        () => {
          // Another folder chosen in the preferences: its first look is not a change of it.
          if (library.directory !== folder) {
            folder = library.directory;
            watcher.reset();
          }

          return library.signature();
        },
        () => service.notifyFolderChanged(),
      );
      const refresher = new SkillRefresher({
        service,
        // Through the chat host, the one way Freelens calls a model.
        runInBackground: ({ cluster, multiview, prompt }) =>
          host.runInBackground({
            clusterId: cluster.id,
            clusterName: cluster.name,
            prompt,
            ...(multiview
              ? {
                  multiview: {
                    ...multiview,
                    clusters: multiview.clusterIds.flatMap((id) => {
                      const member = getClusterById(id);

                      return member ? [{ id, name: member.name.get() }] : [];
                    }),
                  },
                }
              : {}),
          }),
        hasClusterFrame: (clusterId) => clusterFrames.has(clusterId),
        clusterName: (clusterId) => getClusterById(clusterId)?.name.get(),
        multiviewsWith: (clusterId) =>
          preferences.multiviews
            .filter((view) => view.clusterIds.includes(clusterId))
            .map((view) => ({ id: view.id, name: view.name, clusterIds: [...view.clusterIds] })),
        now: () => Date.now(),
        logInfo: (message) => logger.info(message),
      });

      watcher.start();
      setInterval(() => void refresher.tick(), refreshCheckIntervalMs);
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default startSkillsInjectable;
