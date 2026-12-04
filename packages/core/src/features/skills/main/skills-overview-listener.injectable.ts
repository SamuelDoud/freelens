/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { skillsOverviewChannel } from "../common/channels";
import { globalScope, scopesOf } from "../common/scopes";
import shownMultiViewInjectable from "./shown-multiview.injectable";
import skillsServiceInjectable from "./skills-service.injectable";

import type { SkillContext } from "../common/scopes";

const skillsOverviewListenerInjectable = getRequestChannelListenerInjectable({
  id: "skills-overview",
  channel: skillsOverviewChannel,
  getHandler: (di) => {
    const service = di.inject(skillsServiceInjectable);
    const getClusterById = di.inject(getClusterByIdInjectable);
    const state = di.inject(userPreferencesStateInjectable);
    const shown = di.inject(shownMultiViewInjectable);

    return async ({ clusterId, multiviewId, only }) => {
      const cluster = clusterId ? getClusterById(clusterId) : undefined;
      const view = multiviewId
        ? state.multiviews.find((candidate) => candidate.id === multiviewId)
        : clusterId
          ? shown.containing(clusterId)
          : undefined;
      const multiview = view && { id: view.id, name: view.name };
      const context: SkillContext | undefined =
        cluster && clusterId
          ? { cluster: { id: clusterId, name: cluster.name.get() }, ...(multiview ? { multiview } : {}) }
          : undefined;
      const scopes = context
        ? scopesOf(context)
        : [globalScope, ...(multiview ? [{ kind: "multiview" as const, ...multiview }] : [])];

      return service.overview(
        only ? scopes.filter((scope) => scope.kind === only) : scopes,
        only && only !== "cluster" ? undefined : context,
      );
    };
  },
});

export default skillsOverviewListenerInjectable;
