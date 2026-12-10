/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

/** The composer is open while this holds a value: the crash it has attached, if any. */
const composerStateInjectable = getInjectable({
  id: "bug-report-composer-state",
  instantiate: () => observable.box<{ crashId?: string } | undefined>(undefined, { deep: false }),
});

export default composerStateInjectable;
