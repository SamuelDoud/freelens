/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";

export type LoadTerminalFont = (fontFamily: string) => Promise<void>;

const loadTerminalFontInjectable = getInjectable({
  id: "load-terminal-font",
  instantiate: (di): LoadTerminalFont => {
    const logger = di.inject(loggerInjectionToken);

    return async (fontFamily) => {
      try {
        // The bundled fonts are declared in fonts.scss. Any other family is a system font, with nothing to load.
        await document.fonts.load(`10px ${fontFamily}`);
      } catch (error) {
        logger.warn(`[TERMINAL]: failed to load the font ${fontFamily}`, error);
      }
    };
  },
  causesSideEffects: true,
});

export default loadTerminalFontInjectable;
