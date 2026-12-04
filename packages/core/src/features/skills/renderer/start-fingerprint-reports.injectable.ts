/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { reaction } from "mobx";
import { beforeClusterFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import namespaceStoreInjectable from "../../../renderer/components/namespaces/store.injectable";
import reportClusterFingerprintInjectable from "./report-cluster-fingerprint.injectable";

/** Often enough for the main process to see the cluster as connected, which a refresh needs. */
const reportIntervalMs = 10 * 60 * 1000;

const startFingerprintReportsInjectable = getInjectable({
  id: "skills-start-fingerprint-reports",
  instantiate: (di) => ({
    run: () => {
      const reporter = di.inject(reportClusterFingerprintInjectable);
      const namespaceStore = di.inject(namespaceStoreInjectable);

      // Once the namespaces have loaded, and again when they change, at most once a minute.
      reaction(
        () => (namespaceStore.isLoaded ? namespaceStore.items.length : -1),
        () => reporter.report(),
        { fireImmediately: true, delay: 60_000 },
      );
      setInterval(() => reporter.report(), reportIntervalMs);
    },
  }),
  injectionToken: beforeClusterFrameStartsSecondInjectionToken,
});

export default startFingerprintReportsInjectable;
