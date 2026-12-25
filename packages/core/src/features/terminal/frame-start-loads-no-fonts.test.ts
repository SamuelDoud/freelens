/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";
import loadTerminalFontInjectable from "./renderer/fonts/load-font.injectable";

import type { ApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";

describe("terminal fonts when a frame starts", () => {
  let builder: ApplicationBuilder;
  const loadTerminalFont = vi.fn(async () => {});

  beforeEach(() => {
    loadTerminalFont.mockClear();
    builder = getApplicationBuilder();
    builder.beforeWindowStart(({ windowDi }) => {
      windowDi.override(loadTerminalFontInjectable, () => loadTerminalFont);
    });
  });

  it("loads none in the window", async () => {
    await builder.render();

    expect(loadTerminalFont).not.toHaveBeenCalled();
  });

  it("loads none in the frame of a cluster", async () => {
    builder.setEnvironmentToClusterFrame();
    await builder.render();

    expect(loadTerminalFont).not.toHaveBeenCalled();
  });
});
