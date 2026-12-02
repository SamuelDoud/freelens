/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

import type { ClusterCheckSummary } from "../common/summary-channel";

/** In the main frame: what the checks of each cluster opened this session found, for the catalog. */
const clusterCheckSummariesInjectable = getInjectable({
  id: "cluster-check-summaries",
  instantiate: () => observable.map<string, ClusterCheckSummary>({}, { deep: false }),
});

export default clusterCheckSummariesInjectable;
