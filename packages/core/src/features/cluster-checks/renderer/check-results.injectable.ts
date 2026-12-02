/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed, observable } from "mobx";

import type { CheckRunStats } from "../common/all-checks";
import type { Finding } from "../common/finding";

export interface CheckResults {
  readonly findings: readonly Finding[];
  readonly stats: ReadonlyMap<string, CheckRunStats>;
  /** Whether the checks run: the findings are current. */
  readonly running: boolean;
}

/**
 * What the checks found last, written by the runner. Depends on nothing, so that the lists, the
 * details and the sidebar read the findings without starting, or even knowing, the runner.
 */
const checkResultsInjectable = getInjectable({
  id: "cluster-check-results",
  instantiate: () => {
    const results = observable.box<CheckResults>({ findings: [], stats: new Map(), running: false }, { deep: false });
    const findingsByUid = computed(() => {
      const byUid = new Map<string, Finding[]>();

      for (const finding of results.get().findings) {
        byUid.set(finding.uid, [...(byUid.get(finding.uid) ?? []), finding]);
      }

      return byUid;
    });

    return { results, findingsByUid };
  },
});

export default checkResultsInjectable;
