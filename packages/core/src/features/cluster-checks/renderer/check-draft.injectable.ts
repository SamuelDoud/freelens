/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

import type { CheckSource } from "../common/custom/custom-check";

/** A check being written in the editor of the Checks page. */
export interface CheckDraft {
  readonly text: string;
  /** Where it was opened from, to save it back there; a new check when undefined. */
  readonly source?: CheckSource;
  /** What asked for it, to say so above the editor. */
  readonly origin: "user" | "ai";
}

/** The draft the editor shows; the editor is closed when undefined. */
const checkDraftInjectable = getInjectable({
  id: "cluster-check-draft",
  instantiate: () => observable.box<CheckDraft | undefined>(undefined, { deep: false }),
});

export default checkDraftInjectable;
