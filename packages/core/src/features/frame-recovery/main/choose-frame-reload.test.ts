/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { chooseFrameReload } from "./choose-frame-reload";

describe("chooseFrameReload", () => {
  it("ends the process of a frame that has it to itself", () => {
    expect(chooseFrameReload(4242, [100, 200, undefined])).toBe("kill-process");
  });

  it("reloads the window when another frame or the window shares the process", () => {
    expect(chooseFrameReload(4242, [100, 4242])).toBe("reload-window");
  });

  it("reloads the window when the process is not known", () => {
    expect(chooseFrameReload(undefined, [])).toBe("reload-window");
    expect(chooseFrameReload(0, [])).toBe("reload-window");
  });
});
