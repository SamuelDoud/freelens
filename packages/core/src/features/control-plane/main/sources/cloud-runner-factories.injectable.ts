/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import clusterCloudsInjectable from "../../../cloud/main/cluster-clouds.injectable";
import { CloudWatchSourceRunner } from "./cloudwatch";
import { GcmSourceRunner } from "./gcm-promql";
import { sourceRunnerFactoryInjectionToken } from "./source-runner";

/** CloudWatch history, with the credentials tied to the cluster and through the cost guard. */
export const cloudwatchRunnerFactoryInjectable = getInjectable({
  id: "control-plane-cloudwatch-runner",
  instantiate: (di) => {
    const clouds = di.inject(clusterCloudsInjectable);

    return {
      kind: "cloudwatch" as const,
      create: (source) => new CloudWatchSourceRunner(source, { cloudFor: (id) => clouds.forCluster(id, "history") }),
    };
  },
  injectionToken: sourceRunnerFactoryInjectionToken,
});

/** Cloud Monitoring history, with the credentials tied to the cluster and through the cost guard. */
export const gcmRunnerFactoryInjectable = getInjectable({
  id: "control-plane-gcm-promql-runner",
  instantiate: (di) => {
    const clouds = di.inject(clusterCloudsInjectable);

    return {
      kind: "gcm-promql" as const,
      create: (source) => new GcmSourceRunner(source, { cloudFor: (id) => clouds.forCluster(id, "history") }),
    };
  },
  injectionToken: sourceRunnerFactoryInjectionToken,
});
