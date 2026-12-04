/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { stopAllAiChatsChannel } from "../../common/channels";
import runningAiChatsInjectable from "../running-chats.injectable";
import styles from "./stop-all-agents-button.module.scss";

import type { RunningAiChats } from "../running-chats.injectable";

interface Dependencies {
  running: RunningAiChats;
  stopAll: () => void;
}

/** Stops every running agent turn in every chat at once. It is shown only while one is running. */
const NonInjectedStopAllAgentsButton = observer(({ running, stopAll }: Dependencies) => {
  const count = running.count.get();

  return (
    <button
      type="button"
      className={styles.stopAll}
      title="Stop every running AI agent, in every chat"
      data-testid="top-bar-stop-all-agents"
      onClick={stopAll}
    >
      <Icon material="stop_circle" small />
      <span>Stop all agents{count > 1 ? ` (${count})` : ""}</span>
    </button>
  );
});

export const StopAllAgentsButton = withInjectables<Dependencies>(NonInjectedStopAllAgentsButton, {
  getProps: (di, props) => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);

    return {
      ...props,
      running: di.inject(runningAiChatsInjectable),
      stopAll: () => void requestFromChannel(stopAllAiChatsChannel),
    };
  },
});
