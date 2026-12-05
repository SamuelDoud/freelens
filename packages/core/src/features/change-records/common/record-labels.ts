/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { toLabelValue } from "./locks";

export const targetUidLabel = "freelens.app/target-uid";
export const targetKindLabel = "freelens.app/target-kind";
export const targetNameLabel = "freelens.app/target-name";

/** The `labelSelector` of the change records about the object with this kind and name. */
export const recordsAboutSelector = (target: { readonly kind: string; readonly name: string }) =>
  `${targetKindLabel}=${toLabelValue(target.kind)},${targetNameLabel}=${toLabelValue(target.name)}`;
