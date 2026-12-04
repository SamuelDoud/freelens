/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import { emptyAiSpendingState, getAiSpendingStateChannel } from "../common/state";

import type { AiSpendingState } from "../common/state";

/** What Freelens spent on models and its limits, as the main process meters them, in this frame. */
export class AiSpendingMirror {
  private readonly current = observable.box<AiSpendingState>(emptyAiSpendingState, { deep: false });
  private loaded = false;

  constructor(private readonly load: () => Promise<AiSpendingState>) {}

  /** The spending, asked for on first use. */
  get(): AiSpendingState {
    if (!this.loaded) {
      this.loaded = true;
      void this.load().then((state) => this.set(state));
    }

    return this.current.get();
  }

  set(state: AiSpendingState) {
    runInAction(() => this.current.set(state));
  }
}

const aiSpendingMirrorInjectable = getInjectable({
  id: "ai-spending-mirror",
  instantiate: (di) => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);

    return new AiSpendingMirror(() => requestFromChannel(getAiSpendingStateChannel));
  },
});

export default aiSpendingMirrorInjectable;
