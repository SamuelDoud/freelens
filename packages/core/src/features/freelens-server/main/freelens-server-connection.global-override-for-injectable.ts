/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import freelensServerConnectionInjectable from "./freelens-server-connection.injectable";

import type { FreelensServerConnection } from "./freelens-server-connection";

// Tests of the cluster connection see a cluster without a Freelens server; the connection to one
// has tests of its own.
export default getGlobalOverride(
  freelensServerConnectionInjectable,
  () =>
    ({
      connected: async () => {},
      stop: () => {},
      recover: async () => false,
    }) as unknown as FreelensServerConnection,
);
