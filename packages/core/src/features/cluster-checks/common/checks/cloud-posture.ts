/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { postureRules } from "../../../cloud/common/posture-rules";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CloudPostureReport } from "../../../cloud/common/posture";
import type { PostureSubject } from "../../../cloud/common/posture-rules";
import type { CheckDefinition } from "../finding";

/**
 * A stand-in for what has no object in the cluster: the cloud cluster, a node group, an add-on or
 * a subnet. It has no details to open.
 */
export const cloudSubject = (report: CloudPostureReport, subject: PostureSubject): KubeObject =>
  ({
    kind: subject.kind,
    selfLink: "",
    metadata: {
      name: subject.name,
      uid: `cloud:${report.provider}:${report.clusterName}:${subject.kind}:${subject.name}`,
    },
  }) as unknown as KubeObject;

/**
 * The posture checks: the cluster's cloud configuration, read in the main process in the background
 * (once per connection and every six hours) and given to the checks as it is. They read nothing of
 * the cluster's objects, so they cost the checks nothing on a cluster without a cloud.
 */
export const cloudPostureChecks: readonly CheckDefinition[] = postureRules.map((rule) => ({
  id: rule.id,
  title: rule.title,
  severity: rule.severity,
  remedy: rule.remedy,
  run: ({ cloudPosture, now }, finding) =>
    cloudPosture
      ? rule
          .evaluate(cloudPosture, now)
          .map((item) => finding(cloudSubject(cloudPosture, item.subject), item.message, item.severity, item.evidence))
      : [],
}));
