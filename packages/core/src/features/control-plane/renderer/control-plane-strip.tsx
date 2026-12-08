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

import type { ControlPlaneStatus } from "../common/summary";

interface Dependencies {
  readonly status: IObservableValue<ControlPlaneStatus | undefined>;
  readonly navigateToControlPlane: () => void;
}

/**
 * "Control plane: healthy · p99 84 ms · 0.02% errors", the first fact of the cluster overview's
 * information strip, from what the background probe already knows; the numbers appear once the
 * page has sampled. The platform is left to the strip's distribution and the sidebar's badge.
 */
const NonInjectedControlPlaneStrip = observer(({ status, navigateToControlPlane }: Dependencies) => {
  const current = status.get();

  if (!current) {
    return null;
  }

  const { latest } = current;
  const text = [
    healthTitles[current.status],
    ...(latest?.latencyP99 !== undefined ? [`p99 ${formatMetric("apiserver.latencyP99", latest.latencyP99)}`] : []),
    ...(latest?.errorRatio !== undefined ? [`${formatMetric("apiserver.errorRatio", latest.errorRatio)} errors`] : []),
  ].join(" · ");

  return (
    <ClusterInfoFact
      label="Control plane"
      testId="cluster-info-control-plane"
      title={`${text} (${current.provider.name})`}
      value={
        <button
          type="button"
          className={styles.overviewLink}
          onClick={navigateToControlPlane}
          data-testid="control-plane-strip"
        >
          <HealthDot status={current.status} />
          <span>{text}</span>
        </button>
      }
    />
  );
});

export const ControlPlaneStrip = withInjectables<Dependencies>(NonInjectedControlPlaneStrip, {
  getProps: (di) => ({
    status: di.inject(controlPlaneStatusInjectable),
    // Injected on the click: the navigation needs the cluster frame, which the overview's tests do not have.
    navigateToControlPlane: () => di.inject(navigateToControlPlaneInjectable)(),
  }),
});
