/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import homeDirectoryPathInjectable from "../../../common/os/home-directory-path.injectable";
import k8sRequestInjectable from "../../../main/k8s-request.injectable";
import { skillsChangedChannel } from "../common/channels";
import { sharedSkillKey, sharedSkillLabel } from "../common/shared-skills";
import skillsLibraryInjectable from "./skills-library.injectable";
import { SkillsService } from "./skills-service";
import skillsStateInjectable from "./skills-state.injectable";
import { UserSkillsLibrary } from "./user-skills-library";

import type { SharedSkill } from "./skills-service";

/** The shared skills of a cluster are read again after this, not for every turn of every chat. */
const sharedSkillsTtlMs = 60_000;
const maxSharedSkills = 50;

const skillsServiceInjectable = getInjectable({
  id: "skills-service",
  instantiate: (di) => {
    const k8sRequest = di.inject(k8sRequestInjectable);
    const sendMessageToChannel = di.inject(sendMessageToChannelInjectionToken);
    const state = di.inject(skillsStateInjectable);
    const home = di.inject(homeDirectoryPathInjectable);
    const sharedByCluster = new Map<string, { time: number; skills: Promise<readonly SharedSkill[]> }>();
    let notifyTimer: ReturnType<typeof setTimeout> | undefined;

    const readShared = async (clusterId: string): Promise<readonly SharedSkill[]> => {
      const list = (await k8sRequest(
        { id: clusterId },
        `/api/v1/configmaps?labelSelector=${encodeURIComponent(`${sharedSkillLabel}=true`)}&limit=${maxSharedSkills}`,
        { timeout: 10_000 },
      )) as { items?: { metadata?: { name?: string; namespace?: string }; data?: Record<string, string> }[] };

      return (list.items ?? []).flatMap((item) => {
        const text = item.data?.[sharedSkillKey];

        return text && item.metadata?.name && item.metadata.namespace
          ? [{ namespace: item.metadata.namespace, configMap: item.metadata.name, text }]
          : [];
      });
    };

    return new SkillsService({
      library: di.inject(skillsLibraryInjectable),
      userLibrary: new UserSkillsLibrary(() => home),
      home: () => home,
      loadState: () => state.load(),
      saveState: (next) => state.save(next),
      sharedSkills: (clusterId) => {
        const cached = sharedByCluster.get(clusterId);

        if (cached && Date.now() - cached.time < sharedSkillsTtlMs) {
          return cached.skills;
        }

        // A cluster that is not connected, or forbids listing ConfigMaps, shares nothing.
        const skills = readShared(clusterId).catch(() => []);

        sharedByCluster.set(clusterId, { time: Date.now(), skills });

        return skills;
      },
      // Many changes at once (an import, a refresh) tell the views once.
      notifyChanged: () => {
        sharedByCluster.clear();
        clearTimeout(notifyTimer);
        notifyTimer = setTimeout(() => sendMessageToChannel(skillsChangedChannel), 200);
      },
      now: () => new Date(),
      newId: () => randomUUID(),
    });
  },
});

export default skillsServiceInjectable;
