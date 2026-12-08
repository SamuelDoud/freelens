/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { detectionOf, serverHost } from "../../../common/detection";
import { eksTokenCommand } from "./eks-token-command";

import type { Detection, DetectionSignal, DetectionSignals } from "../../../common/provider";

const region = "[a-z]{2}(?:-gov|-iso[a-z]?)?-[a-z]+-\\d";

// The label before the region varies (yl4, gr7, sk1), so only the region and the suffix are matched.
const eksHosts = [
  new RegExp(`\\.(${region})\\.eks\\.amazonaws\\.com$`),
  new RegExp(`\\.(${region})\\.eks\\.global\\.api\\.aws$`),
  new RegExp(`\\.(${region})\\.api\\.aws$`),
  new RegExp(`\\.(${region})\\.eks\\.amazonaws\\.com\\.cn$`),
  new RegExp(`\\.(${region})\\.(?:api\\.)?amazonwebservices\\.com\\.cn$`),
];

const eksArn = new RegExp(`^arn:(aws|aws-cn|aws-us-gov):eks:(${region}):(\\d{12}):cluster/(.+)$`);

const pluginSignal = (signals: DetectionSignals) => {
  const token = eksTokenCommand(signals.exec);

  return token
    ? {
        signal: { kind: "credential-plugin", detail: token.description } satisfies DetectionSignal,
        clusterName: token.clusterName,
        region: token.region,
        profile: token.profile,
        roleArn: token.roleArn,
      }
    : undefined;
};

/** Recognises an EKS cluster from its kubeconfig entry, version and discovery. */
export const detectEks = (signals: DetectionSignals): Detection | undefined => {
  const plugin = pluginSignal(signals);
  const host = serverHost(signals.server);
  const hostRegion = eksHosts.map((pattern) => pattern.exec(host)?.[1]).find(Boolean);
  const arn = [signals.contextName, signals.clusterName, signals.userName]
    .map((name) => eksArn.exec(name))
    .find(Boolean);

  return detectionOf(
    [
      plugin?.signal,
      hostRegion ? { kind: "api-host", detail: `*.${hostRegion} EKS endpoint` } : undefined,
      arn ? { kind: "kubeconfig-names", detail: "EKS cluster ARN" } : undefined,
      signals.apiGroups.includes("metrics.eks.amazonaws.com")
        ? { kind: "discovery", detail: "metrics.eks.amazonaws.com" }
        : undefined,
      signals.version && /-eks-/.test(signals.version) ? { kind: "version", detail: signals.version } : undefined,
    ],
    {
      region: plugin?.region ?? arn?.[2] ?? hostRegion,
      clusterName: plugin?.clusterName ?? arn?.[4],
      partition: arn?.[1],
      account: arn?.[3],
      profile: plugin?.profile,
      roleArn: plugin?.roleArn,
    },
  );
};
