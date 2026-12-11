/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { rootFrameChildComponentInjectionToken } from "@freelensapp/react-application";
import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { BugReportComposer } from "./bug-report-composer";

const bugReportComposerRootFrameChildComponentInjectable = getInjectable({
  id: "bug-report-composer-root-frame-child-component",
  instantiate: () => ({
    id: "bug-report-composer",
    shouldRender: computed(() => true),
    Component: BugReportComposer,
  }),
  injectionToken: rootFrameChildComponentInjectionToken,
});

export default bugReportComposerRootFrameChildComponentInjectable;
