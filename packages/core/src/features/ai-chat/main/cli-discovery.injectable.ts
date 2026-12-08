/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { aiDiscoveryChangedChannel } from "../common/channels";
import { defaultAiChatPreferences } from "../common/preferences";
import { AiCliDiscovery } from "./cli-discovery";
import aiCliHostInjectable from "./cli-host.injectable";

// Creating it has no side effects: the CLIs are asked only on refresh.
const aiCliDiscoveryInjectable = getInjectable({
  id: "ai-chat-cli-discovery",
  instantiate: (di) => {
    const logger = di.inject(loggerInjectionToken);
    const state = di.inject(userPreferencesStateInjectable);
    const sendMessageToChannel = di.inject(sendMessageToChannelInjectionToken);
    const discovery = new AiCliDiscovery({
      host: di.inject(aiCliHostInjectable),
      configuredPaths: () => {
        const preferences = state.aiChat ?? defaultAiChatPreferences;

        return { claude: preferences.claudePath, codex: preferences.codexPath, muse: preferences.musePath };
      },
      logWarn: (message) => logger.warn(message),
      // The file Claude Code reads for the user scope; process.env is the shell-synced environment.
      readLocalClaudeSettings: () => {
        try {
          return readFileSync(
            path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"), "settings.json"),
            "utf8",
          );
        } catch {
          return undefined;
        }
      },
    });

    discovery.onChange((current) => sendMessageToChannel(aiDiscoveryChangedChannel, current));

    return discovery;
  },
});

export default aiCliDiscoveryInjectable;
