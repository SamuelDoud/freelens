/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { bugReportsUrl } from "../../../common/vars";
import { resolveReportsEndpoint } from "../common/endpoint";

/** The receiver; FREELENS_BUG_REPORTS_URL points a test at one of its own. */
const reportsEndpointInjectable = getInjectable({
  id: "bug-reports-endpoint",
  instantiate: () => resolveReportsEndpoint(bugReportsUrl, process.env.FREELENS_BUG_REPORTS_URL),
});

export default reportsEndpointInjectable;
