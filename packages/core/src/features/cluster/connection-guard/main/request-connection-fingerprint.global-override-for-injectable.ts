/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import requestConnectionFingerprintInjectable from "./request-connection-fingerprint.injectable";

// Unit tests reach no cluster: every connection is a different one unless a test says otherwise.
export default getGlobalOverride(requestConnectionFingerprintInjectable, () => {
  let count = 0;

  return async () => ({ cluster: `cluster-${count++}`, user: "user" });
});
