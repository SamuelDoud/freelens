/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { defaultAiChatPreferences, isOpenAiConfigured } from "../../ai-chat/common/preferences";
import { aiProviderLabels, isAiCliProviderId } from "../../ai-chat/common/providers";
import aiCliDiscoveryInjectable from "../../ai-chat/main/cli-discovery.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { classifyEndpoint } from "../common/sources";
import { aiSpendingNoticeChannel, aiSpendingStateChannel } from "../common/state";
import aiLedgerFileInjectable from "./ledger-file.injectable";
import { AiSpendMeter } from "./spend-meter";

const aiSpendMeterInjectable = getInjectable({
  id: "ai-spend-meter",
  instantiate: (di) => {
    const state = di.inject(userPreferencesStateInjectable);
    const discovery = di.inject(aiCliDiscoveryInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const logger = di.inject(loggerInjectionToken);
    const aiChat = () => state.aiChat ?? defaultAiChatPreferences;

    return new AiSpendMeter({
      preferences: () => aiChat().spending,
      detected: (source) =>
        isAiCliProviderId(source) ? discovery.get()[source].billing : classifyEndpoint(aiChat().openAiEndpoint),
      available: (source) =>
        isAiCliProviderId(source) ? discovery.get()[source].state === "found" : isOpenAiConfigured(aiChat()),
      label: (source) => (source === "openai" ? aiChat().openAiLabel : aiProviderLabels[source]),
      ledger: di.inject(aiLedgerFileInjectable),
      now: () => Date.now(),
      notify: (text, level) => send(aiSpendingNoticeChannel, { text, level }),
      publish: (spending) => send(aiSpendingStateChannel, spending),
      logWarn: (message) => logger.warn(message),
    });
  },
});

export default aiSpendMeterInjectable;
