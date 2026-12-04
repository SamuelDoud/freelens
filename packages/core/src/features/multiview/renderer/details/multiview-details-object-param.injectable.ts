/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import createPageParamInjectable from "../../../../renderer/navigation/create-page-param.injectable";

/** The API path of the object whose details the page of a Combined multiview shows. */
const multiViewDetailsObjectParamInjectable = getInjectable({
  id: "multiview-details-object-param",
  instantiate: (di) => di.inject(createPageParamInjectable)({ name: "object" }),
});

export default multiViewDetailsObjectParamInjectable;
