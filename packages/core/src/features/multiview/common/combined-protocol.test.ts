/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { isCombinedMessage, rootOriginOf } from "./combined-protocol";

describe("rootOriginOf", () => {
  it("is the cluster frame's origin without the cluster id in front", () => {
    expect(rootOriginOf({ protocol: "https:", host: "abc123.renderer.freelens.app:35371" }, "abc123")).toBe(
      "https://renderer.freelens.app:35371",
    );
  });
});

describe("isCombinedMessage", () => {
  it("takes only the messages of a Combined multiview", () => {
    expect(isCombinedMessage({ type: "freelens:combined:hello" })).toBe(true);
    expect(isCombinedMessage({ type: "webpackOk" })).toBe(false);
    expect(isCombinedMessage("freelens:combined:hello")).toBe(false);
  });
});
