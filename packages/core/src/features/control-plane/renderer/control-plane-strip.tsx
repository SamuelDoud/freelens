/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { formatMetric } from "../common/format";
import navigateToControlPlaneInjectable from "../common/navigate-to-control-plane.injectable";
import { HealthDot, healthTitles, ProviderBadge } from "./control-plane-badge";
import styles from "./control-plane-page.module.scss";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";

import type { IObservableValue } from "mobx";

import type { ControlPlaneStatus } from "../common/summary";

interface Dependencies {
  readonly status: IObservableValue<ControlPlaneStatus | undefined>;
  readonly navigateToControlPlane: () => void;
}

/**
 * "Control plane · K8s · healthy · p99 84 ms · 0.02% errors" at the top of the cluster overview,
 * from what the background probe already knows; the numbers appear once the page has sampled.
 */
const NonInjectedControlPlaneStrip = observer(({ status, navigateToControlPlane }: Dependencies) => {
  const current = status.get();

  if (!current) {
    return null;
  }

  const { latest } = current;

  return (
    <button type="button" className={styles.strip} onClick={navigateToControlPlane} data-testid="control-plane-strip">
      <span>Control plane</span>
      {" · "}
      <ProviderBadge badge={current.provider.badge} preview={current.provider.preview} title={current.provider.name} />
      {" · "}
      <HealthDot status={current.status} />
      <span>{healthTitles[current.status]}</span>
      {latest?.latencyP99 !== undefined && ` · p99 ${formatMetric("apiserver.latencyP99", latest.latencyP99)}`}
      {latest?.errorRatio !== undefined && ` · ${formatMetric("apiserver.errorRatio", latest.errorRatio)} errors`}
    </button>
  );
});

export const ControlPlaneStrip = withInjectables<Dependencies>(NonInjectedControlPlaneStrip, {
  getProps: (di) => ({
    status: di.inject(controlPlaneStatusInjectable),
    navigateToControlPlane: di.inject(navigateToControlPlaneInjectable),
  }),
});
