/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import { emptyCloudUsageState, getCloudUsageStateChannel } from "../common/state";

import type { CloudUsageState } from "../common/state";

/** The cloud calls of the month and the limit, as the main process counts them, in this frame. */
export class CloudUsageMirror {
  private readonly current = observable.box<CloudUsageState>(emptyCloudUsageState, { deep: false });
  private loaded = false;

  constructor(private readonly load: () => Promise<CloudUsageState>) {}

  /** The usage, asked for on first use. */
  get(): CloudUsageState {
    if (!this.loaded) {
      this.loaded = true;
      void this.load().then((state) => this.set(state));
    }

    return this.current.get();
  }

  set(state: CloudUsageState) {
    runInAction(() => this.current.set(state));
  }
}

const cloudUsageMirrorInjectable = getInjectable({
  id: "cloud-usage-mirror",
  instantiate: (di) => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);

    return new CloudUsageMirror(() => requestFromChannel(getCloudUsageStateChannel));
  },
});

export default cloudUsageMirrorInjectable;
