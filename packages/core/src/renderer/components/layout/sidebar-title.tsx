/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import styles from "./sidebar-title.module.scss";

import type { ReactNode } from "react";

/** The title of a sidebar item with badges: on one line, the label truncated when the sidebar is narrow. */
export const SidebarTitle = ({ label, children }: { label: string; children?: ReactNode }) => (
  <span className={styles.title}>
    <span className={styles.label} title={label}>
      {label}
    </span>
    {children}
  </span>
);

/** Class of a badge, count or dot beside a sidebar label. */
export const sidebarAdornmentClassName = styles.adornment;
