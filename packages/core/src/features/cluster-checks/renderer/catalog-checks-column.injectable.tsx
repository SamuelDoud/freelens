/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { getInjectable } from "@ogre-tools/injectable";
import { observer } from "mobx-react";
import { customCatalogCategoryColumnInjectionToken } from "../../../renderer/components/catalog/columns/custom-token";
import clusterCheckSummariesInjectable from "./check-summaries.injectable";
import styles from "./cluster-checks.module.scss";

import type { ObservableMap } from "mobx";

import type { ClusterCheckSummary } from "../common/summary-channel";

const ChecksCell = observer(
  ({ summaries, clusterId }: { summaries: ObservableMap<string, ClusterCheckSummary>; clusterId: string }) => {
    const summary = summaries.get(clusterId);

    if (!summary) {
      return null;
    }

    const { critical, warning, info } = summary.counts;
    const at = new Date(summary.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

    if (critical + warning + info === 0) {
      return (
        <span
          className={styles.catalogCell}
          title={`No findings, at ${at}`}
          data-testid={`catalog-checks-${clusterId}`}
        >
          <Icon material="check" small />
        </span>
      );
    }

    return (
      <span
        className={styles.catalogCell}
        title={`${critical} critical, ${warning} warnings, ${info} info, at ${at}`}
        data-testid={`catalog-checks-${clusterId}`}
      >
        {critical > 0 && (
          <span className={styles.critical}>
            <Icon material="error" small /> {critical}
          </span>
        )}
        {warning > 0 && (
          <span className={styles.warning}>
            <Icon material="warning_amber" small /> {warning}
          </span>
        )}
      </span>
    );
  },
);

const catalogChecksColumnInjectable = getInjectable({
  id: "catalog-checks-column",
  instantiate: (di) => {
    const summaries = di.inject(clusterCheckSummariesInjectable);

    return {
      group: "entity.k8slens.dev",
      kind: "KubernetesCluster",
      registration: {
        id: "checks",
        priority: 25,
        renderCell: (entity) => <ChecksCell key="checks" summaries={summaries} clusterId={entity.getId()} />,
        sortCallback: (entity) => {
          const counts = summaries.get(entity.getId())?.counts;

          return counts ? counts.critical * 1_000_000 + counts.warning * 1_000 + counts.info : -1;
        },
        titleProps: {
          title: "Checks",
        },
      },
    };
  },
  injectionToken: customCatalogCategoryColumnInjectionToken,
});

export default catalogChecksColumnInjectable;
