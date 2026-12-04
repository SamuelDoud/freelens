/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { changeOfApiWrite } from "./api-writes";
import changePipelineInjectable from "./change-pipeline.injectable";

import type { ApiWrite } from "./api-writes";

/** A write the change pipeline made: what the API server returned, or the reason it was not made. */
export type RouteApiWrite = (write: ApiWrite) => Promise<unknown> | undefined;

/** Why a write through the frame's API was not made, for the caller's own error handling. */
export class ChangeNotMadeError extends Error {}

/**
 * Sends a write of the frame's own API, the one every KubeApi and store uses, through the change
 * pipeline: a dialog that creates an object, a details panel that saves one, a store that patches
 * one. Undefined for a request it does not know how to make into a change, which then goes as it
 * is.
 */
const routeApiWritesInjectable = getInjectable({
  id: "route-api-writes",
  instantiate: (di): RouteApiWrite => {
    const pipeline = di.inject(changePipelineInjectable);
    const cluster = di.inject(hostedClusterInjectable);

    return (write) => {
      const request = changeOfApiWrite(write, cluster?.knownResources ?? []);

      if (!request) {
        return undefined;
      }

      return pipeline.run(request).then((result) => {
        if (result.outcome.result !== "succeeded") {
          throw new ChangeNotMadeError(result.outcome.message ?? `The change was ${result.outcome.result}`);
        }

        return result.result ?? {};
      });
    };
  },
});

export default routeApiWritesInjectable;
