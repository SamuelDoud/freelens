/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import {
  clusterPolicyRef,
  clusterPolicyReportIndex,
  maxKeptFindings,
  policyReportRefs,
  policyReportsCheckId,
} from "./policy-report-index";

import type { CheckDefinition, CheckInputs } from "../finding";

export const policyReportChecks: CheckDefinition[] = [
  {
    id: policyReportsCheckId,
    title: "Policy reports",
    severity: "warning",
    remedy:
      "A policy of the cluster's policy engine, such as Kyverno, reports this object as breaking its rule in audit mode. The message is the policy's own: change the object to follow the rule, or have the policy's owners change the rule or exclude the object. Nothing is blocked: audit-mode policies only report.",
    reads: [...policyReportRefs, clusterPolicyRef],
    run: (inputs: CheckInputs, finding, _reportError, reportStopped) => {
      const reports = policyReportRefs.flatMap((ref) => inputs.objectsOf?.(ref) ?? []);

      if (reports.length === 0 && clusterPolicyReportIndex.size === 0) {
        return [];
      }

      clusterPolicyReportIndex.update(reports);
      clusterPolicyReportIndex.updatePolicies(inputs.objectsOf?.(clusterPolicyRef) ?? []);

      const { findings, total } = clusterPolicyReportIndex.findings();

      if (total > maxKeptFindings) {
        reportStopped?.(
          `shows the ${maxKeptFindings.toLocaleString("en-US")} most severe of ${total.toLocaleString("en-US")} policy findings`,
        );
      }

      return findings;
    },
  },
];
