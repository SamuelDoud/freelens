/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { cssNames, prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import kubeSelectedUrlParamInjectable from "../../../renderer/components/kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import subscribeStoresInjectable from "../../../renderer/kube-watch-api/subscribe-stores.injectable";
import { allChecks, checkById } from "../common/all-checks";
import { checkSeverities } from "../common/finding";
import checkStoresInjectable from "./check-stores.injectable";
import styles from "./cluster-checks.module.scss";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { ClusterContext } from "../../../renderer/cluster-frame-context/cluster-frame-context";
import type { ToggleKubeDetailsPane } from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import type { SubscribeStores } from "../../../renderer/kube-watch-api/kube-watch-api";
import type { PageParam } from "../../../renderer/navigation/page-param";
import type { CheckSeverity, Finding } from "../common/finding";
import type { CheckStores } from "./check-stores.injectable";
import type { ClusterCheckFindings } from "./findings.injectable";

/** How many findings of one check show before "Show all". */
const shownPerCheck = 25;

const severityIcon: Record<CheckSeverity, string> = {
  critical: "error",
  warning: "warning_amber",
  info: "info",
};

const severityLabel: Record<CheckSeverity, string> = {
  critical: "Critical",
  warning: "Warning",
  info: "Info",
};

interface Dependencies {
  readonly checkFindings: ClusterCheckFindings;
  readonly stores: CheckStores;
  readonly subscribeStores: SubscribeStores;
  readonly clusterContext: ClusterContext;
  readonly selectedUrl: PageParam<string>;
  readonly toggleDetails: ToggleKubeDetailsPane;
}

interface CheckGroupProps {
  readonly checkId: string;
  readonly findings: readonly Finding[];
  readonly selectedUrl: string;
  readonly onSelect: (finding: Finding) => void;
}

const CheckGroup = ({ checkId, findings, selectedUrl, onSelect }: CheckGroupProps) => {
  const check = checkById.get(checkId);
  const [open, setOpen] = useState(check?.severity !== "info");
  const [showAll, setShowAll] = useState(false);

  if (!check) {
    return null;
  }

  const shown = showAll ? findings : findings.slice(0, shownPerCheck);
  // The findings come most severe first: one of them may be less severe than the check, never more.
  const severity = findings[0]?.severity ?? check.severity;

  return (
    <section className={styles.group} data-testid={`check-${checkId}`}>
      <button type="button" className={styles.groupHeader} onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon material={open ? "expand_more" : "chevron_right"} small />
        <Icon material={severityIcon[severity]} className={styles[severity]} small />
        <span className={styles.groupTitle}>{check.title}</span>
        <span className={styles.count}>{findings.length}</span>
      </button>
      {open && (
        <>
          <p className={styles.remedy}>{check.remedy}</p>
          {shown.map((finding, index) => (
            <div
              key={`${finding.uid}-${index}`}
              className={cssNames(styles.finding, { [styles.selected]: finding.selfLink === selectedUrl })}
              // Handled here, so that the details drawer does not take it for a click outside it and close.
              onClick={prevDefault(() => onSelect(finding))}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => event.key === "Enter" && onSelect(finding)}
            >
              <span className={styles.object} title={`${finding.kind} ${finding.namespace ?? ""}/${finding.name}`}>
                <span className={styles.objectKind}>{finding.kind} </span>
                {finding.namespace ? `${finding.namespace}/` : ""}
                {finding.name}
              </span>
              <span className={styles.message}>{finding.message}</span>
            </div>
          ))}
          {findings.length > shown.length && (
            <div className={styles.more}>
              <Button plain label={`Show all ${findings.length}`} onClick={() => setShowAll(true)} />
            </div>
          )}
        </>
      )}
    </section>
  );
};

const NonInjectedClusterChecks = observer(
  ({ checkFindings, stores, subscribeStores, clusterContext, selectedUrl, toggleDetails }: Dependencies) => {
    const [hidden, setHidden] = useState<ReadonlySet<CheckSeverity>>(new Set());

    // The checks cover every namespace, whatever the namespace filter selects. A list the user may
    // not read fails to load, and the checks that need it find nothing in it.
    const namespaces = clusterContext.allNamespaces.join("\n");

    useEffect(
      () =>
        subscribeStores(Object.values(stores), {
          namespaces: clusterContext.allNamespaces.slice(),
          onLoadFailure: () => {},
        }),
      [namespaces],
    );

    // The checks run only while this page is open.
    useEffect(() => checkFindings.run(), []);

    const findings = checkFindings.findings.get();
    const counts = Object.fromEntries(
      checkSeverities.map((severity) => [severity, findings.filter((finding) => finding.severity === severity).length]),
    ) as Record<CheckSeverity, number>;
    const byCheck = new Map<string, Finding[]>();

    for (const finding of findings) {
      if (!hidden.has(finding.severity)) {
        byCheck.set(finding.checkId, [...(byCheck.get(finding.checkId) ?? []), finding]);
      }
    }

    const toggle = (severity: CheckSeverity) => {
      const next = new Set(hidden);

      if (next.has(severity)) {
        next.delete(severity);
      } else {
        next.add(severity);
      }
      setHidden(next);
    };

    const renderContent = () => {
      if (!checkFindings.isLoaded.get() && findings.length === 0) {
        return <Spinner center />;
      }

      if (findings.length === 0) {
        return (
          <div className={styles.empty}>
            <Icon material="check" big sticker />
            <p className={styles.emptyTitle}>No issues found</p>
            <p>{`${allChecks.length} checks found nothing to fix in this cluster.`}</p>
          </div>
        );
      }

      return [...byCheck].map(([checkId, group]) => (
        <CheckGroup
          key={checkId}
          checkId={checkId}
          findings={group}
          selectedUrl={selectedUrl.get()}
          onSelect={(finding) => toggleDetails(finding.selfLink)}
        />
      ));
    };

    return (
      <TabLayout scrollable>
        <div className={styles.page} data-testid="cluster-checks">
          <div className={styles.summary}>
            {checkSeverities.map((severity) => (
              <button
                type="button"
                key={severity}
                className={cssNames(styles.chip, { [styles.off]: hidden.has(severity) })}
                onClick={() => toggle(severity)}
                aria-pressed={!hidden.has(severity)}
                data-testid={`checks-${severity}-count`}
              >
                <Icon material={severityIcon[severity]} className={styles[severity]} small />
                {`${severityLabel[severity]} ${counts[severity]}`}
              </button>
            ))}
            <span className={styles.note}>
              {`${allChecks.length} checks over the objects you can list. Nothing on the cluster is changed.`}
            </span>
          </div>
          {renderContent()}
        </div>
      </TabLayout>
    );
  },
);

export const ClusterChecks = withInjectables<Dependencies>(NonInjectedClusterChecks, {
  getProps: (di, props) => ({
    ...props,
    checkFindings: di.inject(clusterCheckFindingsInjectable),
    stores: di.inject(checkStoresInjectable),
    subscribeStores: di.inject(subscribeStoresInjectable),
    clusterContext: di.inject(clusterFrameContextForNamespacedResourcesInjectable),
    selectedUrl: di.inject(kubeSelectedUrlParamInjectable),
    toggleDetails: di.inject(toggleKubeDetailsPaneInjectable),
  }),
});
