/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import { SessionMarker } from "./session-marker";
import sessionMarkerInjectable from "./session-marker.injectable";

export default getGlobalOverride(
  sessionMarkerInjectable,
  () =>
    new SessionMarker({
      read: async () => undefined,
      write: async () => {},
      removeSync: () => {},
      crashDumpSince: async () => false,
      now: () => Date.now(),
    }),
);
