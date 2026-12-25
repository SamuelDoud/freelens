/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeElectronIsReadyInjectionToken } from "@freelensapp/application-for-electron-main";
import { getInjectable } from "@ogre-tools/injectable";
import electronAppInjectable from "../../electron-app/electron-app.injectable";

/**
 * Makes Chromium use its code cache for the bundle of the renderer.
 *
 * With `BackgroundResourceFetch`, which is on by default, Chromium stores the
 * compiled code of a module script but never reads it: it parses the script
 * again at every load. Scripts that are not modules are not affected.
 */
const setupCodeCacheInjectable = getInjectable({
  id: "setup-code-cache",

  instantiate: (di) => ({
    run: () => {
      const { commandLine } = di.inject(electronAppInjectable);
      const disabledByUser = commandLine.getSwitchValue("disable-features");

      commandLine.appendSwitch("disable-features", [disabledByUser, "BackgroundResourceFetch"].filter(Boolean).join());

      return undefined;
    },
  }),

  injectionToken: beforeElectronIsReadyInjectionToken,
});

export default setupCodeCacheInjectable;
