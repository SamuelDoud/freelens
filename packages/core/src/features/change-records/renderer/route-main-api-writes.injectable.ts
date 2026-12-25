/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { routeMainApiWriteInjectionToken } from "../common/main-write-router";
import changePipelineInjectable from "./change-pipeline.injectable";
import { changeOfMainWrite } from "./main-api-writes";

import type { KubeApiResource } from "../../../common/rbac";
import type { RouteMainApiWrite } from "../common/main-write-router";
import type { ChangePipeline } from "./change-pipeline";

/** Helm and kubectl apply of the cluster frame go through its change pipeline. */
const routeMainApiWritesInjectable = getInjectable({
  id: "route-main-api-writes",
  instantiate: (di): RouteMainApiWrite => {
    let resolved: { pipeline: ChangePipeline; knownResources: () => readonly KubeApiResource[] } | null | undefined;

    // Resolved on the first write: outside a cluster frame there is no pipeline, and writes go as they are.
    const resolve = () => {
      if (resolved === undefined) {
        try {
          const cluster = di.inject(hostedClusterInjectable);

          resolved = cluster
            ? {
                pipeline: di.inject(changePipelineInjectable),
                knownResources: () => cluster.knownResources ?? [],
              }
            : null;
        } catch {
          resolved = null;
        }
      }

      return resolved;
    };

    return (write) => {
      const context = resolve();
      const change = context && changeOfMainWrite(write, context.knownResources());

      if (!context || !change) {
        return undefined;
      }

      return context.pipeline
        .run(change.request)
        .then((result) =>
          result.outcome.result === "succeeded"
            ? change.answer()
            : change.notMade(
                result.outcome.message ?? `The change was ${result.outcome.result}`,
                result.outcome.result,
              ),
        );
    };
  },
  injectionToken: routeMainApiWriteInjectionToken,
});

export default routeMainApiWritesInjectable;
