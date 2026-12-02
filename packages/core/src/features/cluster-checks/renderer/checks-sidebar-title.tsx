/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import checkResultsInjectable from "./check-results.injectable";
import styles from "./cluster-checks.module.scss";

import type { IObservableValue } from "mobx";

import type { CheckResults } from "./check-results.injectable";

/** "Checks", with how many critical and warning findings there are while the checks run. */
const NonInjectedChecksSidebarTitle = observer(({ results }: { results: IObservableValue<CheckResults> }) => {
  const { findings, running } = results.get();
  const critical = findings.filter((finding) => finding.severity === "critical").length;
  const warning = findings.filter((finding) => finding.severity === "warning").length;
  const count = critical + warning;

  return (
    <>
      Checks
      {running && count > 0 && (
        <span
          className={cssNames(styles.sidebarCount, { [styles.critical]: critical > 0 })}
          title={`${critical} critical, ${warning} warnings`}
          data-testid="checks-sidebar-count"
        >
          {count}
        </span>
      )}
    </>
  );
});

export const ChecksSidebarTitle = withInjectables<{ results: IObservableValue<CheckResults> }>(
  NonInjectedChecksSidebarTitle,
  {
    getProps: (di, props) => ({ ...props, results: di.inject(checkResultsInjectable).results }),
  },
);
