/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { runInAction } from "mobx";
import emitAppEventInjectable from "../../../../common/app-event-bus/emit-event.injectable";
import appNameInjectable from "../../../../common/vars/app-name.injectable";
import isMacInjectable from "../../../../common/vars/is-mac.injectable";
import { WindowRecovery } from "../../../../features/frame-recovery/main/window-recovery";
import requestQuitOfAppInjectable from "../../../electron-app/features/require-quit.injectable";
import showMessagePopupInjectable from "../../../electron-app/features/show-message-popup.injectable";
import freelensProxyPortInjectable from "../../../freelens-proxy/freelens-proxy-port.injectable";
import { applicationWindowInjectionToken } from "./application-window-injection-token";
import createLensWindowInjectable from "./create-lens-window.injectable";
import waitUntilBundledExtensionsAreLoadedInjectable from "./wait-until-bundled-extensions-are-loaded.injectable";

const createApplicationWindowInjectable = getInjectable({
  id: "create-application-window",

  instantiate: (parentDi) => (id: string) => {
    const windowInjectable = getInjectable({
      id: `application-window-for-${id}`,

      instantiate: (di) => {
        const createLensWindow = di.inject(createLensWindowInjectable);
        const isMac = di.inject(isMacInjectable);
        const applicationName = di.inject(appNameInjectable);
        const waitUntilBundledExtensionsAreLoaded = di.inject(waitUntilBundledExtensionsAreLoadedInjectable);
        const freelensProxyPort = di.inject(freelensProxyPortInjectable);
        const emitAppEvent = di.inject(emitAppEventInjectable);

        const logger = di.inject(loggerInjectionToken);
        const showMessagePopup = di.inject(showMessagePopupInjectable);
        const quitApplication = di.inject(requestQuitOfAppInjectable);

        const recovery = new WindowRecovery({
          reload: () => lensWindow.reload(),
          quit: quitApplication,
          now: () => Date.now(),
          describeContext: () => lensWindow.getLocation() || "an unknown route",
          logError: (message) => logger.error(`[APPLICATION-WINDOW]: ${message}`),
          logWarn: (message) => logger.warn(`[APPLICATION-WINDOW]: ${message}`),
          askAfterRepeatedCrash: async () => {
            const { response } = await showMessagePopup(
              "Freelens",
              "The Freelens window crashed",
              "It has crashed repeatedly. Your cluster connections are kept while you reload.",
              { type: "error", buttons: ["Reload", "Quit"] },
            );

            return response === 1 ? "quit" : "reload";
          },
          askWhileUnresponsive: async () => {
            const { response } = await showMessagePopup(
              "Freelens",
              "The Freelens window is not responding",
              "You can wait for it, or reload it. Your cluster connections are kept while you reload.",
              { type: "warning", buttons: ["Wait", "Reload"] },
            );

            return response === 1 ? "reload" : "wait";
          },
        });

        const lensWindow = createLensWindow({
          id,
          title: applicationName,
          defaultHeight: 900,
          defaultWidth: 1440,
          getContentSource: () => ({
            url: `https://renderer.freelens.app:${freelensProxyPort.get()}`,
          }),
          resizable: true,
          windowFrameUtilitiesAreShown: isMac,
          titleBarStyle: isMac ? "hiddenInset" : "hidden",
          centered: false,
          onFocus: () => {
            emitAppEvent({ name: "app", action: "focus" });
          },
          onBlur: () => {
            emitAppEvent({ name: "app", action: "blur" });
          },
          onDomReady: () => {
            emitAppEvent({ name: "app", action: "dom-ready" });
          },

          onRenderProcessGone: (details) => recovery.onRenderProcessGone(details),
          onUnresponsive: () => recovery.onUnresponsive(),
          onResponsive: () => recovery.onResponsive(),

          onClose: () => {
            recovery.close();
            runInAction(() => {
              parentDi.deregister(windowInjectable);
            });
          },

          beforeOpen: waitUntilBundledExtensionsAreLoaded,
        });

        return lensWindow;
      },

      injectionToken: applicationWindowInjectionToken,
    });

    runInAction(() => {
      parentDi.register(windowInjectable);
    });

    return parentDi.inject(windowInjectable);
  },
});

export default createApplicationWindowInjectable;
