/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { renderFor } from "../test-utils/renderFor";
import confirmInjectable from "./confirm.injectable";
import { ConfirmDialog } from "./confirm-dialog";
import openConfirmDialogInjectable from "./open.injectable";

import type { Mock } from "vitest";

import type { Confirm } from "./confirm.injectable";
import type { OpenConfirmDialog } from "./open.injectable";

describe("<ConfirmDialog>, while the action it confirmed is under way", () => {
  let open: OpenConfirmDialog;
  let confirm: Confirm;
  let finish: () => void;
  let ok: Mock<() => Promise<void>>;
  let cancel: Mock<() => void>;

  const press = (label: string) => act(async () => screen.getByText(label).click());

  beforeEach(async () => {
    const di = getDiForUnitTesting();

    open = di.inject(openConfirmDialogInjectable);
    confirm = di.inject(confirmInjectable);
    renderFor(di)(<ConfirmDialog />);
    ok = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    cancel = vi.fn();
    act(() => open({ message: "Remove all?", labelOk: "Remove", ok, cancel }));
    await press("Remove");
  });

  it("runs the action once, however often its button is pressed", async () => {
    await press("Remove");

    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("closes once the action is done", async () => {
    expect(screen.getByTestId("confirm")).toHaveAttribute("data-waiting", "true");
    await act(async () => finish());

    expect(screen.queryByTestId("confirmation-dialog")).toBeNull();
  });

  it("closes on Cancel, and leaves alone what is asked by the time the action is done", async () => {
    await press("Cancel");

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("confirmation-dialog")).toBeNull();

    act(() => open({ message: "Something else?" }));
    await act(async () => finish());

    expect(screen.getByText("Something else?")).toBeInTheDocument();
  });

  it.each([
    ["Proceed anyway", true],
    ["Cancel", false],
  ])(
    "comes back after a question of the action itself was answered with %s, and can be cancelled",
    async (label, answer) => {
      let answered: Promise<boolean>;

      act(() => {
        answered = confirm({ message: "It is locked", labelOk: "Proceed anyway" });
      });
      expect(screen.getByTestId("confirm")).toHaveAttribute("data-waiting", "false");
      await press(label);

      expect(await answered!).toBe(answer);
      expect(cancel).not.toHaveBeenCalled();
      expect(screen.getByText("Remove all?")).toBeInTheDocument();
      expect(screen.getByTestId("confirm")).toHaveAttribute("data-waiting", "true");

      await press("Cancel");

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("confirmation-dialog")).toBeNull();
    },
  );
});
