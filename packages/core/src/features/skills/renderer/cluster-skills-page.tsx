/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { configMapApiInjectable } from "@freelensapp/kube-api-specifics";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { showErrorNotificationInjectable, showShortInfoNotificationInjectable } from "@freelensapp/notifications";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import { skillsActionChannel } from "../common/channels";
import { generatePrompt, refreshPrompt } from "../common/generation-prompts";
import { sharedSkillConfigMapName, sharedSkillKey, sharedSkillLabel } from "../common/shared-skills";
import { SkillsPanel } from "./skills-panel";

import type { ConfigMapApi } from "@freelensapp/kube-api";
import type { RequestFromChannel } from "@freelensapp/messaging";

import type { Cluster } from "../../../common/cluster/cluster";
import type { OpenAiChat } from "../../ai-chat/renderer/open-ai-chat.injectable";

interface Dependencies {
  readonly cluster: Cluster | undefined;
  readonly openAiChat: OpenAiChat;
  readonly configMapApi: ConfigMapApi;
  readonly requestFromChannel: RequestFromChannel;
  readonly showError: (message: string) => void;
  readonly showInfo: (message: string) => void;
}

const sha256 = async (text: string) =>
  [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * The skills of this cluster's chats: the global ones, those of the multiview the cluster is shown
 * in, the cluster's own, the ones shared in the cluster and the built-in ones.
 */
const NonInjectedClusterSkillsPage = observer(
  ({ cluster, openAiChat, configMapApi, requestFromChannel, showError, showInfo }: Dependencies) => {
    if (!cluster) {
      return null;
    }

    const share = async (name: string, text: string, namespace: string) => {
      const configMap = sharedSkillConfigMapName(name);
      const body = {
        metadata: { name: configMap, namespace, labels: { [sharedSkillLabel]: "true" } },
        data: { [sharedSkillKey]: text },
      };

      try {
        const existing = await configMapApi.get({ name: configMap, namespace }).catch(() => null);

        if (existing) {
          await configMapApi.update({ name: configMap, namespace }, body);
        } else {
          await configMapApi.create({ name: configMap, namespace }, body);
        }

        // What you share yourself you trust, as it is now.
        await requestFromChannel(skillsActionChannel, {
          type: "trust",
          clusterId: cluster.id,
          namespace,
          configMap,
          hash: await sha256(text),
        });
        showInfo(`Shared as the ConfigMap ${namespace}/${configMap}.`);
      } catch (error) {
        showError(`Could not share the skill: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    return (
      <TabLayout scrollable>
        <div data-testid="cluster-skills">
          <SkillsPanel
            context={{ clusterId: cluster.id }}
            clusterId={cluster.id}
            onGenerate={(scope) => void openAiChat(undefined, generatePrompt(scope), scope.kind === "global")}
            onRefresh={(scope, skill) => void openAiChat(undefined, refreshPrompt(scope, skill))}
            onShare={share}
          />
        </div>
      </TabLayout>
    );
  },
);

export const ClusterSkillsPage = withInjectables<Dependencies>(NonInjectedClusterSkillsPage, {
  getProps: (di) => ({
    cluster: di.inject(hostedClusterInjectable),
    openAiChat: di.inject(openAiChatInjectable),
    configMapApi: di.inject(configMapApiInjectable),
    requestFromChannel: di.inject(requestFromChannelInjectionToken),
    showError: di.inject(showErrorNotificationInjectable),
    showInfo: di.inject(showShortInfoNotificationInjectable),
  }),
});
