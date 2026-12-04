/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import changeKubeAccessInjectable from "./kube-access.injectable";
import { drainChange, podsToEvict } from "./requests";
import runChangeInjectable from "./run-change.injectable";

import type { StrictReactNode } from "@freelensapp/utilities";

import type { ChangeRunResult } from "./change-pipeline";
import type { ObjectLike } from "./requests";

export type DrainNode = (
  node: ObjectLike,
  confirmation: { readonly message: StrictReactNode; readonly labelOk: string },
) => Promise<ChangeRunResult>;

/** Drains a node through the change pipeline: its dry run tries the cordon and every eviction. */
const drainNodeInjectable = getInjectable({
  id: "change-drain-node",
  instantiate: (di): DrainNode => {
    const kube = di.inject(changeKubeAccessInjectable);
    const runChange = di.inject(runChangeInjectable);

    return async (node, { message, labelOk }) => {
      const list = await kube({
        method: "GET",
        path: "/api/v1/pods",
        query: { fieldSelector: `spec.nodeName=${node.metadata.name}` },
      });
      const pods = podsToEvict(list?.items ?? []);
      const names = pods.map((pod) => `${pod.metadata.namespace}/${pod.metadata.name}`);

      return runChange(drainChange(node, pods), {
        confirm: {
          labelOk,
          message: (
            <div>
              {message}
              <p>
                {names.length === 0
                  ? "No pod would be evicted."
                  : `Evicts ${names.slice(0, 10).join(", ")}${names.length > 10 ? ` and ${names.length - 10} more` : ""}.`}
              </p>
            </div>
          ),
        },
      });
    };
  },
});

export default drainNodeInjectable;
