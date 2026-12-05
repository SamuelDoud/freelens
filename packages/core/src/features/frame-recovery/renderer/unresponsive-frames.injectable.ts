/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

export interface UnresponsiveFrames {
  /** The cluster frames that stopped answering, with since when */
  readonly since: ReturnType<typeof observable.map<string, number>>;
  /** The ones whose notice the user closed, by cluster and the time they stopped answering */
  readonly dismissed: ReturnType<typeof observable.set<string>>;
}

const unresponsiveFramesInjectable = getInjectable({
  id: "frame-recovery-unresponsive-frames",
  instantiate: (): UnresponsiveFrames => ({
    since: observable.map<string, number>(),
    dismissed: observable.set<string>(),
  }),
});

export default unresponsiveFramesInjectable;
