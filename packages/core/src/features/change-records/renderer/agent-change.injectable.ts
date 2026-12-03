/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { runAgentChange } from "./agent-change";
import changeIdentityInjectable from "./change-identity.injectable";
import changePipelineInjectable from "./change-pipeline.injectable";
import lockStoreInjectable from "./lock-store.injectable";

import type { ChangeVia } from "../common/change-record";
import type { AgentChangeDependencies, AgentChangeResult } from "./agent-change";
import type { ChangeRequest } from "./change-pipeline";

export type RunAgentChange = (
  request: ChangeRequest & { readonly via: ChangeVia },
  options: { readonly overrideLock: boolean; readonly approve: AgentChangeDependencies["approve"] },
) => Promise<AgentChangeResult>;

const agentChangeInjectable = getInjectable({
  id: "agent-change",
  instantiate: (di): RunAgentChange => {
    const pipeline = di.inject(changePipelineInjectable);
    const identity = di.inject(changeIdentityInjectable);
    const lockStore = di.inject(lockStoreInjectable);

    return (request, { overrideLock, approve }) =>
      runAgentChange(
        {
          pipeline,
          actor: identity.actor,
          host: identity.host,
          holdLock: (target, holder) => lockStore.leases.hold(target, holder),
          approve,
        },
        request,
        { overrideLock },
      );
  },
});

export default agentChangeInjectable;
