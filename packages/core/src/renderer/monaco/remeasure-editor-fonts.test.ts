/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterEach, describe, expect, it } from "vitest";
import { getLoadedMonaco, loadMonaco } from "./monaco-loader";
import remeasureEditorFontsInjectable from "./remeasure-editor-fonts.injectable";

describe("remeasureEditorFontsInjectable", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "fonts");
  });

  it("measures the characters of the editors again when a font is loaded, once Monaco is", async () => {
    const fonts = new EventTarget();

    // jsdom does not implement document.fonts
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
    remeasureEditorFontsInjectable.instantiate(undefined as never).run();
    fonts.dispatchEvent(new Event("loadingdone"));
    expect(getLoadedMonaco()).toBeUndefined();

    const { editor } = await loadMonaco();

    expect(editor.remeasureFonts).not.toHaveBeenCalled();

    fonts.dispatchEvent(new Event("loadingdone"));

    expect(editor.remeasureFonts).toHaveBeenCalledTimes(1);
  });
});
