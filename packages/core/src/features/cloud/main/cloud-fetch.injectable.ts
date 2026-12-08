/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { resolveSystemProxyInjectionToken } from "../../../common/utils/resolve-system-proxy/resolve-system-proxy-injection-token";
import { createCloudFetch } from "./cloud-fetch";

const cloudFetchInjectable = getInjectable({
  id: "cloud-fetch",
  instantiate: (di) => {
    const resolveSystemProxy = di.inject(resolveSystemProxyInjectionToken);

    return createCloudFetch((url) => resolveSystemProxy(url));
  },
});

export default cloudFetchInjectable;
