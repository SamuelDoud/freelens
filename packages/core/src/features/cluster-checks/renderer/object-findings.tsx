/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import navigateToChecksInjectable from "../common/navigate-to-checks.injectable";
import { severityIcon } from "./cluster-checks";
import styles from "./cluster-checks.module.scss";
import explainFindingInjectable from "./explain-finding.injectable";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ExplainFinding } from "./explain-finding.injectable";
import type { ClusterCheckFindings } from "./findings.injectable";

interface Dependencies {
  readonly checks: ClusterCheckFindings;
  readonly explain: ExplainFinding;
  readonly navigateToChecks: () => void;
}

/** What the checks found about one object, at the top of its details. */
const NonInjectedObjectFindings = observer(
  ({ object, checks, explain, navigateToChecks }: Dependencies & { object: KubeObject }) => {
    const findings = checks.findingsByUid.get().get(object.getId()) ?? [];

    if (findings.length === 0) {
      return null;
    }

    return (
      <div
        className={cssNames(styles.detailsFindings, { [styles.critical]: findings[0].severity === "critical" })}
        data-testid="object-check-findings"
      >
        {findings.map((finding, index) => {
          const check = checks.checkById.get().get(finding.checkId);

          return (
            <div key={`${finding.checkId}-${index}`}>
              <p>
                <Icon material={severityIcon[finding.severity]} className={styles[finding.severity]} small />{" "}
                <b>{check?.title ?? finding.checkId}</b>: {finding.message}
              </p>
              {check && <p className={styles.remedy}>{check.remedy}</p>}
            </div>
          );
        })}
        <Button
          plain
          label="Explain with AI"
          onClick={() => void explain(findings[0])}
          data-testid="object-findings-explain"
        />
        <Button plain label="All findings" onClick={navigateToChecks} />
      </div>
    );
  },
);

export const ObjectFindings = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedObjectFindings, {
  getProps: (di, props) => ({
    ...props,
    checks: di.inject(clusterCheckFindingsInjectable),
    explain: di.inject(explainFindingInjectable),
    // Resolved on click: a list or a details panel renders in tests without routing.
    navigateToChecks: () => di.inject(navigateToChecksInjectable)(),
  }),
});
