/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import styles from "./control-plane-page.module.scss";

import type { HealthState } from "../common/summary";

export const healthTitles: Record<HealthState, string> = {
  healthy: "healthy",
  warning: "needs attention",
  critical: "unhealthy",
  unknown: "unknown",
};

/** The provider's short name, and "preview" until the provider has been validated on real clusters. */
export const ProviderBadge = ({ badge, preview, title }: { badge: string; preview?: boolean; title?: string }) => (
  <span className={styles.badge} title={title} data-testid="control-plane-badge">
    {badge}
    {preview && <span className={styles.preview}>preview</span>}
  </span>
);

export const HealthDot = ({ status }: { status: HealthState }) => (
  <span
    className={cssNames(styles.dot, styles[status])}
    title={`Control plane ${healthTitles[status]}`}
    data-testid="control-plane-dot"
    data-status={status}
  />
);
