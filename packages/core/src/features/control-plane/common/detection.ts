/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { controlPlaneSignalKinds, genericProviderId } from "./provider";

import type {
  CloudHint,
  CloudId,
  ControlPlaneProvider,
  Detection,
  DetectionSignal,
  DetectionSignals,
  ExecPluginSignal,
} from "./provider";

/** The confidence each kind of signal gives on its own, strongest first. */
export const signalConfidence = {
  choice: 100,
  "credential-plugin": 90,
  "api-host": 85,
  "kubeconfig-names": 80,
  discovery: 75,
  version: 70,
  nodes: 0,
} as const;

/**
 * Combines the signals a provider found: the strongest decides, and each further signal that agrees
 * adds a little, so that two signals beat one of the same strength.
 */
export const confidenceOf = (signals: readonly DetectionSignal[]): number => {
  const strengths = signals
    .filter(({ kind }) => controlPlaneSignalKinds.has(kind))
    .map(({ kind }) => signalConfidence[kind])
    .sort((left, right) => right - left);

  if (strengths.length === 0) {
    return 0;
  }

  return Math.min(strengths[0] === 100 ? 100 : 99, strengths[0] + 2 * (strengths.length - 1));
};

export interface ProviderSelection {
  readonly provider: ControlPlaneProvider;
  readonly detection: Detection;
  /** Providers that claimed the cluster with the same confidence, when the tie gave the generic one. */
  readonly conflict?: readonly string[];
  /** The cloud the nodes run on, for a cluster no managed provider claims. */
  readonly cloudHint?: CloudHint;
}

const nodeClouds: readonly {
  readonly cloud: CloudId;
  readonly test: (signals: Pick<DetectionSignals, "node">) => string | undefined;
}[] = [
  {
    cloud: "aws",
    test: ({ node }) =>
      node?.providerID?.startsWith("aws://")
        ? "node providerID aws://"
        : node?.labels["eks.amazonaws.com/nodegroup"]
          ? "node label eks.amazonaws.com/nodegroup"
          : undefined,
  },
  {
    cloud: "gcp",
    test: ({ node }) =>
      node?.providerID?.startsWith("gce://")
        ? "node providerID gce://"
        : node?.labels["cloud.google.com/gke-nodepool"]
          ? "node label cloud.google.com/gke-nodepool"
          : undefined,
  },
  {
    cloud: "azure",
    test: ({ node }) =>
      node?.providerID?.startsWith("azure://")
        ? "node providerID azure://"
        : node?.labels["kubernetes.azure.com/agentpool"]
          ? "node label kubernetes.azure.com/agentpool"
          : undefined,
  },
];

/** The cloud a node's markers name, if any. Weak: a self-managed cluster on EC2 has `aws://` nodes. */
export const cloudHintOf = (signals: Pick<DetectionSignals, "node">): CloudHint | undefined => {
  for (const { cloud, test } of nodeClouds) {
    const detail = test(signals);

    if (detail) {
      return { cloud, detail };
    }
  }

  return undefined;
};

/**
 * Picks the provider of a cluster. A managed provider is chosen only when a control-plane signal
 * names it; node signals alone never do. Two providers that claim the cluster with the same
 * confidence give the generic provider, with the conflict recorded for the page.
 */
export const selectProvider = (
  providers: readonly ControlPlaneProvider[],
  signals: DetectionSignals,
): ProviderSelection => {
  const generic = providers.find(({ id }) => id === genericProviderId);

  if (!generic) {
    throw new Error("The generic control-plane provider is not registered");
  }

  const chosen = signals.choice ? providers.find(({ id }) => id === signals.choice) : undefined;

  if (chosen) {
    const detected = chosen.detect(signals);

    return {
      provider: chosen,
      detection: {
        confidence: 100,
        signals: [{ kind: "choice", detail: "chosen in Cluster Settings" }, ...(detected?.signals ?? [])],
        identity: detected?.identity,
      },
    };
  }

  const claims = providers
    .filter(({ id }) => id !== genericProviderId)
    .flatMap((provider) => {
      const detection = provider.detect(signals);

      return detection && detection.signals.some(({ kind }) => controlPlaneSignalKinds.has(kind))
        ? [{ provider, detection }]
        : [];
    })
    .sort((left, right) => right.detection.confidence - left.detection.confidence);

  const cloudHint = cloudHintOf(signals);
  const [best, second] = claims;

  if (!best) {
    return { provider: generic, detection: { confidence: 0, signals: [] }, cloudHint };
  }

  if (second && second.detection.confidence === best.detection.confidence) {
    return {
      provider: generic,
      detection: { confidence: 0, signals: [] },
      conflict: claims
        .filter(({ detection }) => detection.confidence === best.detection.confidence)
        .map(({ provider }) => provider.id),
      cloudHint,
    };
  }

  return best;
};

/** The value of a command-line option, as `--name value` or `--name=value`. */
export const optionValue = (args: readonly string[], ...names: readonly string[]): string | undefined => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    for (const name of names) {
      if (arg === name) {
        return args[index + 1];
      }

      if (arg.startsWith(`${name}=`)) {
        return arg.slice(name.length + 1);
      }
    }
  }

  return undefined;
};

/** The file name of a command, without its directory or a Windows extension. */
export const commandName = (exec: ExecPluginSignal | undefined): string =>
  (exec?.command ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(exe|cmd|bat)$/i, "")
    .toLowerCase();

/** The host of the kubeconfig's server URL, lowercased; empty when it is not a URL. */
export const serverHost = (server: string): string => {
  try {
    return new URL(server).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** Builds a detection from the signals a provider found, or nothing when it found none. */
export const detectionOf = (
  signals: readonly (DetectionSignal | undefined)[],
  identity: Detection["identity"],
): Detection | undefined => {
  const found = signals.filter((signal): signal is DetectionSignal => signal !== undefined);

  if (found.length === 0) {
    return undefined;
  }

  const definedIdentity =
    identity && Object.values(identity).some((value) => value !== undefined)
      ? (Object.fromEntries(
          Object.entries(identity).filter(([, value]) => value !== undefined),
        ) as Detection["identity"])
      : undefined;

  return { confidence: confidenceOf(found), signals: found, identity: definedIdentity };
};
