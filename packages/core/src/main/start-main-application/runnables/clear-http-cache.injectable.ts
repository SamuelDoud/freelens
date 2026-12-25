/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeApplicationIsLoadingInjectionToken } from "@freelensapp/application";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { session } from "electron";
import freelensProxyPortInjectable from "../../freelens-proxy/freelens-proxy-port.injectable";
import lastFreelensProxyPortInjectable from "../../freelens-proxy/last-freelens-proxy-port.injectable";
import setupFreelensProxyInjectable from "./setup-freelens-proxy.injectable";

/**
 * Empties the HTTP cache and the code cache of the session every window uses,
 * unless the proxy listens on the port of the last run of this version. On
 * another port, which Chromium takes for another site, and in another version,
 * which has other files, what earlier runs left there is never used again, so
 * both caches would only grow. The clearing is not awaited, so a large cache
 * does not hold up the start.
 */
const clearHttpCacheInjectable = getInjectable({
  id: "clear-http-cache",

  instantiate: (di) => ({
    run: async () => {
      const logger = di.inject(loggerInjectionToken);
      const lastFreelensProxyPort = di.inject(lastFreelensProxyPortInjectable);
      const port = di.inject(freelensProxyPortInjectable).get();

      if (port === (await lastFreelensProxyPort.get())) {
        return;
      }

      session.defaultSession.clearCache().then(
        () => logger.info("[HTTP-CACHE] Cleared the HTTP cache"),
        (error) => logger.error("[HTTP-CACHE] Failed to clear the HTTP cache", { error }),
      );
      session.defaultSession.clearCodeCaches({}).then(
        () => logger.info("[HTTP-CACHE] Cleared the code cache"),
        (error) => logger.error("[HTTP-CACHE] Failed to clear the code cache", { error }),
      );

      await lastFreelensProxyPort.set(port);
    },
    runAfter: setupFreelensProxyInjectable,
  }),

  causesSideEffects: true,

  injectionToken: beforeApplicationIsLoadingInjectionToken,
});

export default clearHttpCacheInjectable;
