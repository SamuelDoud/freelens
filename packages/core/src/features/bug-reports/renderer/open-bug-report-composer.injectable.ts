/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { runInAction } from "mobx";
import composerStateInjectable from "./composer-state.injectable";

export type OpenBugReportComposer = (crashId?: string) => void;

const openBugReportComposerInjectable = getInjectable({
  id: "open-bug-report-composer",
  instantiate: (di): OpenBugReportComposer => {
    const state = di.inject(composerStateInjectable);

    return (crashId) => runInAction(() => state.set(crashId ? { crashId } : {}));
  },
});

export default openBugReportComposerInjectable;
