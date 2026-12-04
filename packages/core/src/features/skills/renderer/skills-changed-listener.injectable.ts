/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { runInAction } from "mobx";
import { skillsChangedChannel } from "../common/channels";
import skillsRevisionInjectable from "./skills-revision.injectable";

const skillsChangedListenerInjectable = getMessageChannelListenerInjectable({
  id: "skills-changed",
  channel: skillsChangedChannel,
  getHandler: (di) => {
    const revision = di.inject(skillsRevisionInjectable);

    return () => runInAction(() => revision.set(revision.get() + 1));
  },
});

export default skillsChangedListenerInjectable;
