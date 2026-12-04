/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

/** Where a timeline should open: the object, by `timelineKey`, and the time it should end at. */
export interface TimelineFocus {
  readonly key: string;
  readonly until: number;
}

/** "Deployment/shop/payments"; a namespace or another cluster-scoped object has no namespace part. */
export const timelineKey = (object: { readonly kind: string; readonly namespace?: string; readonly name: string }) =>
  `${object.kind}/${object.namespace ?? ""}/${object.name}`;

/** Set by "What changed before this"; the object's timeline takes it when it shows. */
const timelineFocusInjectable = getInjectable({
  id: "timeline-focus",
  instantiate: () => observable.box<TimelineFocus | undefined>(undefined, { deep: false }),
});

export default timelineFocusInjectable;
