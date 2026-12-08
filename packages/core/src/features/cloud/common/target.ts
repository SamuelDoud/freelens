/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { eksTokenCommand } from "../../control-plane/providers/eks/common/eks-token-command";

import type { DetectedIdentity, Detection } from "../../control-plane/common/provider";
import type { CloudId } from "./clouds";
import type { ClusterCloudPreferences } from "./preferences";
import type { CloudUnavailable } from "./unavailable";

/**
 * The kubeconfig entry of a cluster's context, as the kubeconfig has it. The same shape as the
 * kubeconfig part of the control-plane detection signals.
 */
export interface KubeconfigSignals {
  readonly server: string;
  readonly contextName: string;
  readonly clusterName: string;
  readonly userName: string;
  readonly exec?: {
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
  };
}

/** How the credentials were tied to the cluster: by its kubeconfig, or by the user in Cluster Settings → Cloud. */
export type TargetSource = "kubeconfig" | "settings";

export interface AwsTarget {
  readonly cloud: "aws";
  readonly provider: "eks";
  readonly clusterName: string;
  readonly region: string;
  readonly partition?: string;
  readonly account?: string;
  /** The profile the plugin names; the SDK's default chain when undefined. */
  readonly profile?: string;
  /** The role the plugin assumes with the profile's credentials. */
  readonly roleArn?: string;
  /**
   * The tool that keeps the profile's credentials when the plugin runs inside it, whose keychain
   * the AWS SDK cannot read: a failure then says how to give the profile a `credential_process`.
   */
  readonly credentialWrapper?: "aws-vault" | "granted";
  /** Other files than ~/.aws/config and ~/.aws/credentials, when the plugin's environment names them. */
  readonly configFile?: string;
  readonly credentialsFile?: string;
  readonly source: TargetSource;
  /** What tied the credentials, for the user: "aws eks get-token --profile prod". */
  readonly tiedBy: string;
}

export interface GcpTarget {
  readonly cloud: "gcp";
  readonly provider: "gke";
  /** Undefined when the kubeconfig's names do not say: the identity check then needs the project from the settings. */
  readonly project?: string;
  readonly location?: string;
  readonly clusterName?: string;
  /** The plugin runs with `--use_application_default_credentials`. */
  readonly applicationDefault: boolean;
  /** The plugin's gcloud configuration: `CLOUDSDK_CONFIG`, `CLOUDSDK_CORE_ACCOUNT`. */
  readonly env: Readonly<Record<string, string>>;
  /** The directory of the plugin, where gcloud usually is too. */
  readonly pluginDirectory?: string;
  readonly source: TargetSource;
  readonly tiedBy: string;
}

export interface AzureTarget {
  readonly cloud: "azure";
  readonly provider: "aks";
  /** The plugin's `AZURE_CONFIG_DIR`. */
  readonly env: Readonly<Record<string, string>>;
  readonly source: TargetSource;
  readonly tiedBy: string;
}

export type CloudTarget = AwsTarget | GcpTarget | AzureTarget;

/**
 * Where a cluster's cloud calls would go:
 * - `target`: credentials are tied, and calls may be made;
 * - `none`: not a cloud cluster, or the user chose the generic provider; nothing is called, and
 *   nothing is wrong;
 * - `unavailable`: a cloud cluster without usable tied credentials; nothing is called, and the
 *   reason says what to do.
 */
export type TargetResolution =
  | { readonly kind: "target"; readonly target: CloudTarget }
  | { readonly kind: "none"; readonly message: string }
  | {
      readonly kind: "unavailable";
      readonly cloud?: CloudId;
      readonly provider?: string;
      readonly unavailable: CloudUnavailable;
    };

/** What the control-plane detection found, as far as the credentials need it. */
export interface DetectedCloud {
  /** The provider detection chose: "eks", "gke", "aks", "generic", or another. */
  readonly providerId: string;
  /** The cloud whose credentials the provider's sources use. */
  readonly cloud?: CloudId;
  /** The kubeconfig's own credential plugin named the provider, so it ties credentials. */
  readonly tiedByPlugin: boolean;
  /** The provider was chosen in Cluster Settings rather than detected. */
  readonly chosen?: boolean;
  readonly identity?: DetectedIdentity;
}

/** The detection of a cluster, as the credentials need it. */
export const detectedCloudOf = (selection: {
  readonly provider: { readonly id: string; readonly cloud?: CloudId };
  readonly detection: Detection;
}): DetectedCloud => ({
  providerId: selection.provider.id,
  ...(selection.provider.cloud ? { cloud: selection.provider.cloud } : {}),
  tiedByPlugin: selection.detection.signals.some(({ kind }) => kind === "credential-plugin"),
  chosen: selection.detection.signals.some(({ kind }) => kind === "choice"),
  ...(selection.detection.identity ? { identity: selection.detection.identity } : {}),
});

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

const commandName = (command: string | undefined) =>
  (command ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(exe|cmd|bat)$/i, "")
    .toLowerCase();

const commandDirectory = (command: string) => {
  const index = Math.max(command.lastIndexOf("/"), command.lastIndexOf("\\"));

  return index > 0 ? command.slice(0, index) : undefined;
};

/** The variables of the plugin's environment that say where a cloud CLI keeps its configuration. */
const pick = (env: Readonly<Record<string, string>>, keys: readonly string[]): Record<string, string> =>
  Object.fromEntries(keys.filter((key) => env[key]).map((key) => [key, env[key]]));

const noCredentials = (cloud: CloudId, provider: string, message: string): TargetResolution => ({
  kind: "unavailable",
  cloud,
  provider,
  unavailable: { reason: "no-credentials", message },
});

const awsTarget = (
  detected: DetectedCloud,
  signals: KubeconfigSignals,
  settings: ClusterCloudPreferences,
): TargetResolution => {
  const exec = signals.exec;
  const token = detected.tiedByPlugin ? eksTokenCommand(exec) : undefined;
  const identity = detected.identity ?? {};
  const named = settings.aws ?? {};
  const profile = named.profile || (token ? identity.profile : undefined);
  const clusterName = named.clusterName || identity.clusterName;
  const region = named.region || identity.region;
  const fromSettings = Boolean(named.profile || named.clusterName || named.region);

  if (!token && !named.profile) {
    return noCredentials(
      "aws",
      "eks",
      exec
        ? `No AWS credentials are tied to this cluster: its kubeconfig signs in with \`${commandName(exec.command) || "a command"}\`, which Freelens does not recognise as \`aws eks get-token\`. Pick an AWS profile in Cluster Settings → Cloud.`
        : "No AWS credentials are tied to this cluster: its kubeconfig signs in without `aws eks get-token`. Pick an AWS profile in Cluster Settings → Cloud.",
    );
  }

  if (!clusterName) {
    return noCredentials(
      "aws",
      "eks",
      "The EKS cluster's name is not in the kubeconfig. Name it in Cluster Settings → Cloud.",
    );
  }

  if (!region) {
    return noCredentials(
      "aws",
      "eks",
      "The EKS cluster's region is not in the kubeconfig. Name it in Cluster Settings → Cloud.",
    );
  }

  const files = token ? pick(token.env, ["AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE"]) : {};
  const credentialWrapper = token?.wrappers.includes("aws-vault")
    ? "aws-vault"
    : token?.wrappers.some((wrapper) => wrapper === "assume" || wrapper === "assumego")
      ? "granted"
      : undefined;

  return {
    kind: "target",
    target: {
      cloud: "aws",
      provider: "eks",
      clusterName,
      region,
      ...(identity.partition ? { partition: identity.partition } : {}),
      ...(identity.account ? { account: identity.account } : {}),
      ...(profile ? { profile } : {}),
      ...(token && identity.roleArn ? { roleArn: identity.roleArn } : {}),
      ...(credentialWrapper && !named.profile ? { credentialWrapper } : {}),
      ...(files.AWS_CONFIG_FILE ? { configFile: files.AWS_CONFIG_FILE } : {}),
      ...(files.AWS_SHARED_CREDENTIALS_FILE ? { credentialsFile: files.AWS_SHARED_CREDENTIALS_FILE } : {}),
      source: fromSettings ? "settings" : "kubeconfig",
      tiedBy:
        token && !fromSettings
          ? `${token.description}${profile ? `, profile ${profile}` : ", default profile"}`
          : `Cluster Settings${profile ? `, profile ${profile}` : ""}`,
    },
  };
};

const gcpTarget = (
  detected: DetectedCloud,
  signals: KubeconfigSignals,
  settings: ClusterCloudPreferences,
): TargetResolution => {
  const exec = signals.exec;
  const tied = detected.tiedByPlugin && commandName(exec?.command) === "gke-gcloud-auth-plugin";

  if (!tied) {
    return noCredentials(
      "gcp",
      "gke",
      "No Google Cloud credentials are tied to this cluster: its kubeconfig does not run gke-gcloud-auth-plugin.",
    );
  }

  const env = exec?.env ?? {};
  const identity = detected.identity ?? {};
  const named = settings.gcp ?? {};
  const project = named.project || identity.project || env.CLOUDSDK_CORE_PROJECT;
  const location = named.location || identity.location;
  const clusterName = named.clusterName || identity.clusterName;

  if (!project) {
    return noCredentials(
      "gcp",
      "gke",
      "The GKE cluster's project is not in the kubeconfig's names. Name it in Cluster Settings → Cloud.",
    );
  }

  return {
    kind: "target",
    target: {
      cloud: "gcp",
      provider: "gke",
      project,
      ...(location ? { location } : {}),
      ...(clusterName ? { clusterName } : {}),
      applicationDefault: (exec?.args ?? []).includes("--use_application_default_credentials"),
      env: pick(env, ["CLOUDSDK_CONFIG", "CLOUDSDK_CORE_ACCOUNT", "CLOUDSDK_ACTIVE_CONFIG_NAME"]),
      ...(exec && commandDirectory(exec.command) ? { pluginDirectory: commandDirectory(exec.command) } : {}),
      source: named.project ? "settings" : "kubeconfig",
      tiedBy: `gke-gcloud-auth-plugin${env.CLOUDSDK_CORE_ACCOUNT ? `, account ${env.CLOUDSDK_CORE_ACCOUNT}` : ""}`,
    },
  };
};

const azureTarget = (detected: DetectedCloud, signals: KubeconfigSignals): TargetResolution => {
  const exec = signals.exec;
  const login = optionValue(exec?.args ?? [], "--login", "-l") ?? exec?.env.AAD_LOGIN_METHOD;

  if (!detected.tiedByPlugin || commandName(exec?.command) !== "kubelogin" || login !== "azurecli") {
    return noCredentials(
      "azure",
      "aks",
      "Freelens reads Azure only with the Azure CLI's sign-in, which the kubeconfig's kubelogin uses with `--login azurecli`.",
    );
  }

  return {
    kind: "target",
    target: {
      cloud: "azure",
      provider: "aks",
      env: pick(exec?.env ?? {}, ["AZURE_CONFIG_DIR"]),
      source: "kubeconfig",
      tiedBy: "kubelogin --login azurecli",
    },
  };
};

/**
 * The credentials tied to a cluster, from what the control-plane detection found, the kubeconfig
 * entry and Cluster Settings → Cloud. Reads nothing but its arguments: no file, no request. Only
 * the kubeconfig's own credential plugin ties credentials; the user may name others in the
 * settings. Freelens never tries another profile, account or project on its own.
 */
export const resolveCloudTarget = (
  detected: DetectedCloud,
  signals: KubeconfigSignals,
  settings: ClusterCloudPreferences = {},
  options: { readonly remoteHost?: string } = {},
): TargetResolution => {
  if (!detected.cloud) {
    return {
      kind: "none",
      message: detected.chosen
        ? "The generic provider is chosen in Cluster Settings → Cloud: no cloud calls."
        : "No cloud provider detected: Freelens makes no cloud call for this cluster.",
    };
  }

  const resolved =
    detected.cloud === "aws"
      ? awsTarget(detected, signals, settings)
      : detected.cloud === "gcp"
        ? gcpTarget(detected, signals, settings)
        : azureTarget(detected, signals);

  if (resolved.kind === "target" && resolved.target.source === "kubeconfig" && options.remoteHost) {
    return noCredentials(
      resolved.target.cloud,
      resolved.target.provider,
      `The kubeconfig's credential plugin runs on ${options.remoteHost}, whose cloud credentials Freelens does not have. Name credentials in Cluster Settings → Cloud to use this computer's.`,
    );
  }

  return resolved;
};
