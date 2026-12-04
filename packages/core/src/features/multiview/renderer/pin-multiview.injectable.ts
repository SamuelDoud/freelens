/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { when } from "mobx";
import catalogEntityRegistryInjectable from "../../../renderer/api/catalog/entity/registry.injectable";
import activeHotbarInjectable from "../../hotbar/storage/common/active.injectable";
import { multiViewEntityId } from "../common/multiview";

export type PinMultiView = (multiviewId: string) => void;

/** How long a new multiview's entity may take to reach the catalog of the window */
const entityTimeoutMs = 10_000;

/**
 * Pins a new multiview to the cluster bar, once the main process has put it
 * in the catalog, so that it is opened like a cluster from then on.
 */
const pinMultiViewInjectable = getInjectable({
  id: "pin-multiview",
  instantiate: (di): PinMultiView => {
    const entityRegistry = di.inject(catalogEntityRegistryInjectable);
    const activeHotbar = di.inject(activeHotbarInjectable);

    return (multiviewId) => {
      const entityId = multiViewEntityId(multiviewId);

      void when(() => Boolean(entityRegistry.getById(entityId)), { timeout: entityTimeoutMs })
        .then(() => {
          const entity = entityRegistry.getById(entityId);
          const hotbar = activeHotbar.get();

          if (entity && hotbar && !hotbar.hasEntity(entityId)) {
            hotbar.addEntity(entity);
          }
        })
        .catch(() => {
          // Not in the catalog in time: the user pins it from its menu.
        });
    };
  },
});

export default pinMultiViewInjectable;
