/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { rootFrameChildComponentInjectionToken } from "@freelensapp/react-application";
import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { AddToMultiViewDialog } from "./add-to-multiview-dialog";

const addToMultiViewDialogRootFrameChildComponentInjectable = getInjectable({
  id: "add-to-multiview-dialog-root-frame-child-component",
  instantiate: () => ({
    id: "add-to-multiview-dialog",
    shouldRender: computed(() => true),
    Component: AddToMultiViewDialog,
  }),
  injectionToken: rootFrameChildComponentInjectionToken,
});

export default addToMultiViewDialogRootFrameChildComponentInjectable;
