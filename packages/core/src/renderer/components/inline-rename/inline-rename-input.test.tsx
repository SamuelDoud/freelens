/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InlineRenameInput } from "./inline-rename-input";

const setup = (value = "AI chat") => {
  const onSave = vi.fn();
  const onCancel = vi.fn();

  render(<InlineRenameInput value={value} onSave={onSave} onCancel={onCancel} data-testid="name" />);

  return { onSave, onCancel, input: screen.getByTestId("name") as HTMLInputElement };
};

describe("InlineRenameInput", () => {
  it("starts focused with the name selected", () => {
    const { input } = setup();

    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("AI chat".length);
  });

  it("saves what was typed on Enter, once", async () => {
    const user = userEvent.setup();
    const { onSave, onCancel } = setup();

    await user.keyboard("pods{Enter}");

    expect(onSave).toHaveBeenCalledExactlyOnceWith("pods");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Escape without saving, also when the field is left after", async () => {
    const user = userEvent.setup();
    const { onSave, onCancel, input } = setup();

    await user.keyboard("pods{Escape}");
    input.blur();

    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("passes an empty name on, for the caller to restore the default", async () => {
    const user = userEvent.setup();
    const { onSave } = setup();

    await user.keyboard("{Backspace}{Enter}");

    expect(onSave).toHaveBeenCalledExactlyOnceWith("");
  });

  it("saves when the field is left", async () => {
    const user = userEvent.setup();
    const { onSave } = setup();

    await user.keyboard("logs");
    await user.tab();

    expect(onSave).toHaveBeenCalledExactlyOnceWith("logs");
  });
});
