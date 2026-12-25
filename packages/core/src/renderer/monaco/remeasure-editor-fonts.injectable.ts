/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { beforeFrameStartsFirstInjectionToken } from "../before-frame-starts/tokens";
import { onMonacoLoaded } from "./monaco-loader";

/**
 * The browser loads the font of the editor when the first editor shows it,
 * and Monaco keeps the character widths it measured before that.
 */
const remeasureEditorFontsInjectable = getInjectable({
  id: "remeasure-editor-fonts",
  instantiate: () => ({
    run: () => {
      onMonacoLoaded(({ editor }) => {
        document.fonts.addEventListener("loadingdone", () => editor.remeasureFonts());
      });
    },
  }),
  causesSideEffects: true,
  injectionToken: beforeFrameStartsFirstInjectionToken,
});

export default remeasureEditorFontsInjectable;
