/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it } from "vitest";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import dockStoreInjectable from "../../../renderer/components/dock/dock/store.injectable";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import { aiChatTabId } from "./ai-chat-dock-tab";
import aiChatMirrorInjectable, { AiChatMirror } from "./chat-mirror.injectable";
import syncAiChatDockTabsInjectable from "./sync-ai-chat-dock-tabs.injectable";

import type { DockStore } from "../../../renderer/components/dock/dock/store";
import type { AiChatSnapshot } from "../common/chat-state";

const chat = (id: string, title: string, placement: AiChatSnapshot["placement"] = "bottom"): AiChatSnapshot => ({
  id,
  clusterId: "cluster-1",
  clusterName: "homelab",
  title,
  placement,
  provider: "claude",
  model: "m",
  effort: "e",
  allowChanges: false,
  running: false,
  items: [],
  seq: 0,
});

describe("syncAiChatDockTabs", () => {
  let mirror: AiChatMirror;
  let dockStore: DockStore;

  beforeEach(async () => {
    const di = getDiForUnitTesting();

    mirror = new AiChatMirror({
      list: async () => [chat("a", "AI chat"), chat("b", "AI chat 2")],
      get: async () => undefined,
      create: async () => chat("c", "AI chat 3"),
      command: async () => {},
    });
    di.override(aiChatMirrorInjectable, () => mirror);
    di.override(hostedClusterInjectable, () => ({ id: "cluster-1" }) as never);
    dockStore = di.inject(dockStoreInjectable);

    await di.inject(syncAiChatDockTabsInjectable).run();
  });

  it("makes a tab titled with the chat's title for each chat at the bottom", () => {
    expect(dockStore.getTabById(aiChatTabId("a"))?.title).toBe("AI chat");
    expect(dockStore.getTabById(aiChatTabId("b"))?.title).toBe("AI chat 2");
  });

  it("renames the tab when the chat is renamed, by a delta from the main process", () => {
    mirror.receive({ kind: "delta", delta: { chatId: "a", seq: 1, settings: { title: "Failing pods" } } });

    expect(dockStore.getTabById(aiChatTabId("a"))?.title).toBe("Failing pods");
    expect(dockStore.getTabById(aiChatTabId("b"))?.title).toBe("AI chat 2");
  });

  it("makes a tab, with the title, for a chat opened later, and drops the tab of one that moved", () => {
    mirror.update(chat("c", "AI chat 3"));
    mirror.receive({ kind: "delta", delta: { chatId: "b", seq: 1, settings: { placement: "right" } } });

    expect(dockStore.getTabById(aiChatTabId("c"))?.title).toBe("AI chat 3");
    expect(dockStore.getTabById(aiChatTabId("b"))).toBeUndefined();
  });
});
