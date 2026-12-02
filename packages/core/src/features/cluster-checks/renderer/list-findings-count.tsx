/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import navigateToChecksInjectable from "../common/navigate-to-checks.injectable";
import checkResultsInjectable from "./check-results.injectable";
import styles from "./cluster-checks.module.scss";

import type { IObservableValue } from "mobx";

import type { ClusterContext } from "../../../renderer/cluster-frame-context/cluster-frame-context";
import type { CheckResults } from "./check-results.injectable";

interface Dependencies {
  readonly results: IObservableValue<CheckResults>;
  readonly navigateToChecks: () => void;
  readonly clusterContext: ClusterContext;
}

/** In the header of a list: how many of the objects it shows the checks found a problem with. */
const NonInjectedListFindingsCount = observer(
  ({ kind, results, navigateToChecks, clusterContext }: Dependencies & { kind: string }) => {
    // Only the namespaces the list shows: a finding elsewhere would point at a row that is not there.
    const shown = clusterContext.hasSelectedAll ? undefined : new Set(clusterContext.contextNamespaces);
    const objects = new Set(
      results
        .get()
        .findings.filter(
          (finding) =>
            finding.kind === kind &&
            finding.severity !== "info" &&
            (!shown || finding.namespace === undefined || shown.has(finding.namespace)),
        )
        .map((finding) => finding.uid),
    );

    if (objects.size === 0) {
      return null;
    }

    return (
      <span
        className={styles.listInfo}
        onClick={navigateToChecks}
        title="The checks found a problem with these objects: their rows are marked. Open Checks"
        data-testid="list-check-findings"
      >
        <Icon material="fact_check" small />
        {`${objects.size} with check findings`}
      </span>
    );
  },
);

export const ListFindingsCount = withInjectables<Dependencies, { kind: string }>(NonInjectedListFindingsCount, {
  getProps: (di, props) => ({
    ...props,
    results: di.inject(checkResultsInjectable).results,
    // Resolved on click: a list or a details panel renders in tests without routing.
    navigateToChecks: () => di.inject(navigateToChecksInjectable)(),
    clusterContext: di.inject(clusterFrameContextForNamespacedResourcesInjectable),
  }),
});
