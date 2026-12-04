/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import { KubeRequestError } from "./kube-access";
import changeKubeAccessInjectable from "./kube-access.injectable";

// Unit tests of the views have no cluster behind the pipeline: no locks, no records in a cluster.
export default getGlobalOverride(changeKubeAccessInjectable, () => async () => {
  throw new KubeRequestError("No cluster in unit tests", 503);
});
