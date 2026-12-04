/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";

import type { AiChatMultiview } from "../../ai-chat/main/chat-host";

/**
 * The multiview the main window shows. A chat is created from the dock of a pane's cluster frame,
 * which does not know it is in a multiview; this tells which one it is.
 */
const shownMultiViewInjectable = getInjectable({
  id: "skills-shown-multiview",
  instantiate: (di) => {
    const state = di.inject(userPreferencesStateInjectable);
    const getClusterById = di.inject(getClusterByIdInjectable);
    let shownId: string | undefined;

    return {
      set: (id: string | undefined) => {
        shownId = id;
      },
      /** The multiview shown now, when it has this cluster in a pane. */
      containing: (clusterId: string): AiChatMultiview | undefined => {
        const view = state.multiviews.find((candidate) => candidate.id === shownId);

        if (!view?.clusterIds.includes(clusterId)) {
          return undefined;
        }

        return {
          id: view.id,
          name: view.name,
          // A plain copy: the stored list is observable, which cannot cross to another process.
          clusterIds: [...view.clusterIds],
          clusters: view.clusterIds.flatMap((id) => {
            const cluster = getClusterById(id);

            return cluster ? [{ id, name: cluster.name.get() }] : [];
          }),
        };
      },
    };
  },
});

export default shownMultiViewInjectable;
