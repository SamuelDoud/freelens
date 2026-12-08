/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { ClusterInfoFact } from "../../../renderer/components/cluster/cluster-info-strip";
import { formatMetric } from "../common/format";
import navigateToControlPlaneInjectable from "../common/navigate-to-control-plane.injectable";
import { HealthDot, healthTitles } from "./control-plane-badge";
import styles from "./control-plane-page.module.scss";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";

import type { IObservableValue } from "mobx";

import type { NavigateToControlPlane } from "../common/navigate-to-control-plane.injectable";
import type { ControlPlaneStatus } from "../common/summary";

interface Dependencies {
  readonly status: IObservableValue<ControlPlaneStatus | undefined>;
  readonly navigateToControlPlane: NavigateToControlPlane;
}

/**
 * "Control plane: healthy · p99 84 ms · 0.02% errors", the first fact of the cluster overview's
 * information strip, from what the background probe already knows; the numbers appear once the
 * page has sampled. The health opens the page's overview, the numbers its API server. The platform
 * is left to the strip's distribution and the sidebar's badge.
 */
const NonInjectedControlPlaneStrip = observer(({ status, navigateToControlPlane }: Dependencies) => {
  const current = status.get();

  if (!current) {
    return null;
  }

  const { latest } = current;
  const numbers = [
    ...(latest?.latencyP99 !== undefined ? [`p99 ${formatMetric("apiserver.latencyP99", latest.latencyP99)}`] : []),
    ...(latest?.errorRatio !== undefined ? [`${formatMetric("apiserver.errorRatio", latest.errorRatio)} errors`] : []),
  ].join(" · ");
  const text = [healthTitles[current.status], numbers].filter(Boolean).join(" · ");

  return (
    <ClusterInfoFact
      label="Control plane"
      testId="cluster-info-control-plane"
      title={`${text} (${current.provider.name})`}
      value={
        <span data-testid="control-plane-strip">
          <button type="button" className={styles.overviewLink} onClick={() => navigateToControlPlane()}>
            <HealthDot status={current.status} />
            <span>{healthTitles[current.status]}</span>
          </button>
          {numbers && (
            <>
              {" · "}
              <button
                type="button"
                className={styles.overviewLink}
                onClick={() => navigateToControlPlane("apiserver")}
                data-testid="control-plane-strip-apiserver"
              >
                <span>{numbers}</span>
              </button>
            </>
          )}
        </span>
      }
    />
  );
});

export const ControlPlaneStrip = withInjectables<Dependencies>(NonInjectedControlPlaneStrip, {
  getProps: (di) => ({
    status: di.inject(controlPlaneStatusInjectable),
    // Injected on the click: the navigation needs the cluster frame, which the overview's tests do not have.
    navigateToControlPlane: (page) => di.inject(navigateToControlPlaneInjectable)(page),
  }),
});
