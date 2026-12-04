/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

/** Counts the changes of the skills the main process told of: the views read them again on each. */
const skillsRevisionInjectable = getInjectable({
  id: "skills-revision",
  instantiate: () => observable.box(0),
});

export default skillsRevisionInjectable;
