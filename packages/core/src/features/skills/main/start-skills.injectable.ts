/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import clusterFramesInjectable from "../../../common/cluster-frames.injectable";
import { defaultAiChatPreferences } from "../../ai-chat/common/preferences";
import { aiTools } from "../../ai-chat/common/tools";
import aiChatHostInjectable from "../../ai-chat/main/chat-host.injectable";
import { estimateTokens } from "../../check-model/common/analysis";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { SkillRefresher } from "./skill-refresher";
import { SkillsFolderWatcher } from "./skills-folder-watcher";
import skillsLibraryInjectable from "./skills-library.injectable";
import skillsServiceInjectable from "./skills-service.injectable";

/**
 * How often the user's own skill folders are looked at while "Use my skills" is on: they are read
 * only for listing, and may be on a share.
 */
const userSkillsPollIntervalMs = 5000;

/** How often the refresher looks for a generated skill that is due. */
const refreshCheckIntervalMs = 10 * 60 * 1000;

/** A refresh surveys the cluster and reads the skill: what it reads comes on top of its prompt. */
const refreshInputTokens = 30_000;
const refreshOutputTokens = 6_000;
const refreshToolCalls = 40;
const refreshTimeoutMs = 10 * 60 * 1000;

/** Every tool that only reads, the skill tools among them: a refresh proposes, it changes nothing. */
const readTools = aiTools.filter((tool) => tool.access === "read").map((tool) => tool.name);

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
      // Polled for the same reasons as the skills folder; while "Use my skills" is off, it reads nothing.
      const userSkillsWatcher = new SkillsFolderWatcher(
        () => service.userSkillsSignature(),
        () => service.notifyUserSkillsChanged(),
        userSkillsPollIntervalMs,
      );
      const refresher = new SkillRefresher({
        service,
        // Through the chat host, the one way Freelens calls a model.
        // As background work, with the background model of the check model's settings, metered
        // and limited by the spend limiter like the check model's runs.
        runInBackground: async ({ cluster, multiview, prompt }) => {
          const { provider, model, effort } = (preferences.aiChat ?? defaultAiChatPreferences).checkModel;
          const result = await host.runBackground({
            feature: "skill-generation",
            clusterId: cluster.id,
            clusterName: cluster.name,
            provider,
            model,
            effort,
            prompt,
            tools: readTools,
            maxToolCalls: refreshToolCalls,
            estimate: { input: estimateTokens(prompt) + refreshInputTokens, output: refreshOutputTokens },
            timeoutMs: refreshTimeoutMs,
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
          });

          if (!result.ok) {
            logger.info(`[SKILLS]: a background refresh did not finish: ${result.message}`);
          }
        },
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
      userSkillsWatcher.start();
      setInterval(() => void refresher.tick(), refreshCheckIntervalMs);
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default startSkillsInjectable;
