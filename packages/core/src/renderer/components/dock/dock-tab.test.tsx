/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { renderFor } from "../test-utils/renderFor";
import { TabKind } from "./dock/store";
import { DockTab } from "./dock-tab";

import type { Mock } from "vitest";

import type { DiRender } from "../test-utils/renderFor";
import type { DockTab as DockTabModel } from "./dock/store";

describe("DockTab renaming", () => {
  let render: DiRender;
  let onRename: Mock<(title: string) => void>;
  const tab: DockTabModel = { id: "ai-chat-1", kind: TabKind.AI_CHAT, title: "AI chat", pinned: false };

  beforeEach(() => {
    render = renderFor(getDiForUnitTesting());
    onRename = vi.fn<(title: string) => void>();
  });

  it("edits the name in place on a double-click, and saves it with Enter", async () => {
    const user = userEvent.setup();

    render(<DockTab value={tab} icon="smart_toy" onRename={onRename} />);
    await user.dblClick(screen.getByTestId("dock-tab-title-ai-chat-1"));
    await user.keyboard("Failing pods{Enter}");

    expect(onRename).toHaveBeenCalledExactlyOnceWith("Failing pods");
    expect(screen.queryByTestId("dock-tab-rename-ai-chat-1")).toBeNull();
  });

  it("leaves the name as it is on Escape", async () => {
    const user = userEvent.setup();

    render(<DockTab value={tab} icon="smart_toy" onRename={onRename} />);
    await user.dblClick(screen.getByTestId("dock-tab-title-ai-chat-1"));
    await user.keyboard("other{Escape}");

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByTestId("dock-tab-title-ai-chat-1")).toHaveTextContent("AI chat");
  });

  it("passes an emptied name on, for the default to be restored", async () => {
    const user = userEvent.setup();

    render(<DockTab value={tab} icon="smart_toy" onRename={onRename} />);
    await user.dblClick(screen.getByTestId("dock-tab-title-ai-chat-1"));
    await user.keyboard("{Backspace}{Enter}");

    expect(onRename).toHaveBeenCalledExactlyOnceWith("");
  });

  it("renames from Rename in the tab's context menu", async () => {
    const user = userEvent.setup();

    render(<DockTab value={tab} icon="smart_toy" onRename={onRename} />);
    await user.pointer({ keys: "[MouseRight]", target: screen.getByTestId("dock-tab-for-ai-chat-1") });
    await user.click(await screen.findByText("Rename"));
    await user.keyboard("From menu{Enter}");

    expect(onRename).toHaveBeenCalledExactlyOnceWith("From menu");
  });

  it("does not rename a tab that has no rename action", async () => {
    const user = userEvent.setup();

    render(<DockTab value={{ ...tab, kind: TabKind.TERMINAL }} icon="terminal" />);
    await user.dblClick(screen.getByTestId("dock-tab-title-ai-chat-1"));

    expect(screen.queryByTestId("dock-tab-rename-ai-chat-1")).toBeNull();
  });
});
