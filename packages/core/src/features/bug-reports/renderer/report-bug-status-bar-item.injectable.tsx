/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { getInjectable } from "@ogre-tools/injectable";
import { withInjectables } from "@ogre-tools/injectable-react";
import { computed } from "mobx";
import { statusBarItemInjectionToken } from "../../../renderer/components/status-bar/status-bar-item-injection-token";
import openBugReportComposerInjectable from "./open-bug-report-composer.injectable";

import type { OpenBugReportComposer } from "./open-bug-report-composer.injectable";

const NonInjectedReportBugStatusBarItem = ({ openComposer }: { openComposer: OpenBugReportComposer }) => (
  <Icon
    material="bug_report"
    small
    interactive
    tooltip="Report a bug"
    onClick={() => openComposer()}
    data-testid="report-bug-status-bar-item"
  />
);

const ReportBugStatusBarItem = withInjectables<{ openComposer: OpenBugReportComposer }>(
  NonInjectedReportBugStatusBarItem,
  { getProps: (di) => ({ openComposer: di.inject(openBugReportComposerInjectable) }) },
);

const reportBugStatusBarItemInjectable = getInjectable({
  id: "report-bug-status-bar-item",
  instantiate: () => ({
    component: ReportBugStatusBarItem,
    position: "right" as const,
    visible: computed(() => true),
  }),
  injectionToken: statusBarItemInjectionToken,
});

export default reportBugStatusBarItemInjectable;
