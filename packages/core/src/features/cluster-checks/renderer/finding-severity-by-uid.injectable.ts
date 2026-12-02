/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, computed } from "mobx";
import { checkSeverities } from "../common/finding";
import checkResultsInjectable from "./check-results.injectable";

import type { CheckSeverity } from "../common/finding";

/**
 * The worst severity of the findings of each object, by uid, for the lists. Compared by value, so
 * that a run of the checks that finds the same does not render the rows again.
 */
const findingSeverityByUidInjectable = getInjectable({
  id: "check-finding-severity-by-uid",
  instantiate: (di) => {
    const { results } = di.inject(checkResultsInjectable);

    return computed(
      () => {
        const worst = new Map<string, CheckSeverity>();

        for (const finding of results.get().findings) {
          const current = worst.get(finding.uid);

          if (!current || checkSeverities.indexOf(finding.severity) < checkSeverities.indexOf(current)) {
            worst.set(finding.uid, finding.severity);
          }
        }

        return worst;
      },
      { equals: compareStructural },
    );
  },
});

export default findingSeverityByUidInjectable;
