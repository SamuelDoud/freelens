/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { runInAction } from "mobx";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import clustersInjectable from "../../cluster/storage/common/clusters.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { defaultAiChatPreferences } from "../common/preferences";
import aiChatMirrorInjectable from "./chat-mirror.injectable";

import type { AiChatPlacement } from "../common/preferences";

/**
 * Opens a chat; with a message, sends it as the user's first. With `fleet`, the chat can read every
 * cluster connected in Freelens, not only this one.
 */
export type OpenAiChat = (placement?: AiChatPlacement, message?: string, fleet?: boolean) => Promise<void>;

/** Opens a new chat about this cluster frame's cluster, where the user last put a chat or where asked. */
const openAiChatInjectable = getInjectable({
  id: "open-ai-chat",
  instantiate: (di): OpenAiChat => {
    const mirror = di.inject(aiChatMirrorInjectable);
    const state = di.inject(userPreferencesStateInjectable);
    const clusters = di.inject(clustersInjectable);

    return async (placement, message, fleet) => {
      const cluster = di.inject(hostedClusterInjectable);

      if (!cluster) {
        return;
      }

      // Opening a chat at all is what the glowing robot buttons wait for.
      runInAction(() => {
        state.aiChat = { ...(state.aiChat ?? defaultAiChatPreferences), discovered: true };
      });

      const chat = await mirror.create({
        clusterId: cluster.id,
        clusterName: cluster.name.get(),
        placement,
        ...(fleet ? { fleet, clusters: clusters.get().map(({ id, name }) => ({ id, name: name.get() })) } : {}),
      });

      if (message) {
        await mirror.command({ type: "send", chatId: chat.id, text: message });
      }
    };
  },
});

export default openAiChatInjectable;
