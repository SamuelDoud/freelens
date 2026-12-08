/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { ResizeDirection, ResizeGrowthDirection, ResizeSide, ResizingAnchor } from "@freelensapp/resizing-anchor";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useRef, useState } from "react";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { defaultAiChatPreferences } from "../common/preferences";
import styles from "./ai-chat-right-panel.module.scss";
import { AiChatView } from "./ai-chat-view";
import aiChatMirrorInjectable from "./chat-mirror.injectable";

import type { Cluster } from "../../../common/cluster/cluster";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { AiChatMirror } from "./chat-mirror.injectable";

interface Dependencies {
  mirror: AiChatMirror;
  cluster: Cluster | undefined;
  state: UserPreferencesState;
}

/** The chats of this cluster placed at the right, beside the cluster view, full height and resizable. */
const NonInjectedAiChatRightPanel = observer(({ mirror, cluster, state }: Dependencies) => {
  const chats = cluster ? mirror.forCluster(cluster.id, "right") : [];
  const [selected, setSelected] = useState<string>();
  const preferences = state.aiChat ?? defaultAiChatPreferences;
  // The width follows the pointer in local state, and is written to the
  // preferences once, when the drag ends: every write is persisted and synced.
  const [dragWidth, setDragWidth] = useState<number>();
  const draggedWidth = useRef<number | undefined>(undefined);

  if (chats.length === 0) {
    return null;
  }

  const shown = chats.find((chat) => chat.id === selected) ?? chats[chats.length - 1];
  const width = dragWidth ?? preferences.rightPanelWidth;
  const setWidth = (rightPanelWidth: number) => {
    state.aiChat = { ...preferences, rightPanelWidth };
  };
  const endDrag = () => {
    const finalWidth = draggedWidth.current;

    draggedWidth.current = undefined;
    setDragWidth(undefined);

    if (finalWidth !== undefined && finalWidth !== preferences.rightPanelWidth) {
      setWidth(finalWidth);
    }
  };

  return (
    <div className={styles.rightPanel} style={{ width }} data-testid="ai-chat-right-panel">
      <ResizingAnchor
        direction={ResizeDirection.HORIZONTAL}
        placement={ResizeSide.LEADING}
        growthDirection={ResizeGrowthDirection.RIGHT_TO_LEFT}
        getCurrentExtent={() => draggedWidth.current ?? preferences.rightPanelWidth}
        onDrag={(newWidth) => {
          draggedWidth.current = newWidth;
          setDragWidth(newWidth);
        }}
        onEnd={endDrag}
        onDoubleClick={() => setWidth(defaultAiChatPreferences.rightPanelWidth)}
        minExtent={280}
        maxExtent={1200}
      />
      {chats.length > 1 && (
        <div className={styles.tabs}>
          {chats.map((chat) => (
            <button
              type="button"
              key={chat.id}
              className={cssNames(styles.tab, { [styles.active]: chat.id === shown.id })}
              title={chat.title}
              onClick={() => setSelected(chat.id)}
            >
              {chat.title}
            </button>
          ))}
        </div>
      )}
      <AiChatView key={shown.id} chatId={shown.id} />
    </div>
  );
});

export const AiChatRightPanel = withInjectables<Dependencies>(NonInjectedAiChatRightPanel, {
  getProps: (di, props) => ({
    ...props,
    mirror: di.inject(aiChatMirrorInjectable),
    cluster: di.inject(hostedClusterInjectable),
    state: di.inject(userPreferencesStateInjectable),
  }),
});
