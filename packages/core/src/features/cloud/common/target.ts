/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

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

/** The application id of the AKS API server, which kubelogin asks a token for. */
const aksServerApplicationId = "6dae42f8-4368-4678-94ff-3960e28e3630";

const region = "[a-z]{2}(?:-gov|-iso[a-z]?)?-[a-z]+-\\d";
const eksHosts = [
  new RegExp(`\\.(${region})\\.eks\\.amazonaws\\.com$`),
  new RegExp(`\\.(${region})\\.eks\\.global\\.api\\.aws$`),
  new RegExp(`\\.(${region})\\.api\\.aws$`),
  new RegExp(`\\.(${region})\\.eks\\.amazonaws\\.com\\.cn$`),
  new RegExp(`\\.(${region})\\.(?:api\\.)?amazonwebservices\\.com\\.cn$`),
];
const eksArn = new RegExp(`^arn:(aws|aws-cn|aws-us-gov):eks:(${region}):(\\d{12}):cluster/(.+)$`);
// gcloud names the context gke_<project>_<location>_<cluster>; project ids hold no underscore.
const gkeName = /^gke_([a-z][a-z0-9-]{4,28}[a-z0-9])_([a-z]+-[a-z]+\d(?:-[a-z])?)_(.+)$/;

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

const hostOf = (server: string) => {
  try {
    return new URL(server).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** The variables of the plugin's environment that say where a cloud CLI keeps its configuration. */
const pick = (env: Readonly<Record<string, string>>, keys: readonly string[]): Record<string, string> =>
  Object.fromEntries(keys.filter((key) => env[key]).map((key) => [key, env[key]]));

/** What a kubeconfig without a credential plugin says about the cloud it runs in, if anything. */
const cloudHint = (signals: KubeconfigSignals): { cloud: CloudId; provider: string } | undefined => {
  const host = hostOf(signals.server);
  const names = [signals.contextName, signals.clusterName, signals.userName];

  if (eksHosts.some((pattern) => pattern.test(host)) || names.some((name) => eksArn.test(name))) {
    return { cloud: "aws", provider: "eks" };
  }

  if (host.endsWith(".gke.goog") || names.some((name) => gkeName.test(name))) {
    return { cloud: "gcp", provider: "gke" };
  }

  if (host.endsWith(".azmk8s.io")) {
    return { cloud: "azure", provider: "aks" };
  }

  return undefined;
};

const noCredentials = (cloud: CloudId, provider: string, message: string): TargetResolution => ({
  kind: "unavailable",
  cloud,
  provider,
  unavailable: { reason: "no-credentials", message },
});

const awsTarget = (signals: KubeconfigSignals, settings: ClusterCloudPreferences): TargetResolution | undefined => {
  const exec = signals.exec;
  const command = commandName(exec?.command);
  const args = exec?.args ?? [];
  const env = exec?.env ?? {};
  const isGetToken = command === "aws" && args.includes("eks") && args.includes("get-token");
  const isAuthenticator = command === "aws-iam-authenticator";
  const arn = [signals.contextName, signals.clusterName, signals.userName]
    .map((name) => eksArn.exec(name))
    .find(Boolean);
  const hostRegion = eksHosts.map((pattern) => pattern.exec(hostOf(signals.server))?.[1]).find(Boolean);
  const chosen = settings.provider === "eks" || Boolean(settings.aws?.profile || settings.aws?.clusterName);

  if (!isGetToken && !isAuthenticator && !chosen) {
    return undefined;
  }

  const fromPlugin = isGetToken
    ? {
        clusterName: optionValue(args, "--cluster-name", "--cluster-id"),
        region: optionValue(args, "--region"),
        profile: optionValue(args, "--profile"),
        roleArn: optionValue(args, "--role-arn"),
      }
    : isAuthenticator
      ? {
          clusterName: optionValue(args, "-i", "--cluster-id"),
          region: optionValue(args, "--region"),
          profile: undefined,
          roleArn: optionValue(args, "-r", "--role"),
        }
      : {};
  const tied = isGetToken || isAuthenticator;
  const profile = settings.aws?.profile || (tied ? (fromPlugin.profile ?? env.AWS_PROFILE) : undefined);
  const clusterName = settings.aws?.clusterName || fromPlugin.clusterName || arn?.[4];
  const targetRegion =
    settings.aws?.region ||
    fromPlugin.region ||
    (tied ? (env.AWS_REGION ?? env.AWS_DEFAULT_REGION) : undefined) ||
    arn?.[2] ||
    hostRegion;
  const fromSettings = Boolean(settings.aws?.profile || settings.aws?.clusterName || settings.aws?.region);

  if (!tied && !settings.aws?.profile) {
    return noCredentials(
      "aws",
      "eks",
      "No AWS credentials are tied to this cluster: its kubeconfig does not run `aws eks get-token`. Name a profile in Cluster Settings → Cloud.",
    );
  }

  if (!clusterName) {
    return noCredentials(
      "aws",
      "eks",
      "The EKS cluster's name is not in the kubeconfig. Name it in Cluster Settings → Cloud.",
    );
  }

  if (!targetRegion) {
    return noCredentials(
      "aws",
      "eks",
      "The EKS cluster's region is not in the kubeconfig. Name it in Cluster Settings → Cloud.",
    );
  }

  const files = tied ? pick(env, ["AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE"]) : {};

  return {
    kind: "target",
    target: {
      cloud: "aws",
      provider: "eks",
      clusterName,
      region: targetRegion,
      ...(arn ? { partition: arn[1], account: arn[3] } : {}),
      ...(profile ? { profile } : {}),
      ...(fromPlugin.roleArn ? { roleArn: fromPlugin.roleArn } : {}),
      ...(files.AWS_CONFIG_FILE ? { configFile: files.AWS_CONFIG_FILE } : {}),
      ...(files.AWS_SHARED_CREDENTIALS_FILE ? { credentialsFile: files.AWS_SHARED_CREDENTIALS_FILE } : {}),
      source: fromSettings ? "settings" : "kubeconfig",
      tiedBy: fromSettings
        ? `Cluster Settings${profile ? `, profile ${profile}` : ""}`
        : `${isGetToken ? "aws eks get-token" : "aws-iam-authenticator"}${profile ? `, profile ${profile}` : ", default profile"}`,
    },
  };
};

const gcpTarget = (signals: KubeconfigSignals, settings: ClusterCloudPreferences): TargetResolution | undefined => {
  const exec = signals.exec;
  const plugin = commandName(exec?.command) === "gke-gcloud-auth-plugin";
  const chosen = settings.provider === "gke" || Boolean(settings.gcp?.project);

  if (!plugin && !chosen) {
    return undefined;
  }

  if (!plugin) {
    return noCredentials(
      "gcp",
      "gke",
      "No Google Cloud credentials are tied to this cluster: its kubeconfig does not run gke-gcloud-auth-plugin.",
    );
  }

  const env = exec?.env ?? {};
  const name = [signals.contextName, signals.clusterName].map((candidate) => gkeName.exec(candidate)).find(Boolean);
  const project = settings.gcp?.project || name?.[1] || env.CLOUDSDK_CORE_PROJECT;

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
      ...(settings.gcp?.location || name?.[2] ? { location: settings.gcp?.location || name?.[2] } : {}),
      ...(settings.gcp?.clusterName || name?.[3] ? { clusterName: settings.gcp?.clusterName || name?.[3] } : {}),
      applicationDefault: (exec?.args ?? []).includes("--use_application_default_credentials"),
      env: pick(env, ["CLOUDSDK_CONFIG", "CLOUDSDK_CORE_ACCOUNT", "CLOUDSDK_ACTIVE_CONFIG_NAME"]),
      ...(exec && commandDirectory(exec.command) ? { pluginDirectory: commandDirectory(exec.command) } : {}),
      source: settings.gcp?.project ? "settings" : "kubeconfig",
      tiedBy: `gke-gcloud-auth-plugin${env.CLOUDSDK_CORE_ACCOUNT ? `, account ${env.CLOUDSDK_CORE_ACCOUNT}` : ""}`,
    },
  };
};

const azureTarget = (signals: KubeconfigSignals, settings: ClusterCloudPreferences): TargetResolution | undefined => {
  const exec = signals.exec;
  const args = exec?.args ?? [];
  const plugin =
    commandName(exec?.command) === "kubelogin" &&
    optionValue(args, "--server-id", "--serverid") === aksServerApplicationId;

  if (!plugin && settings.provider !== "aks") {
    return undefined;
  }

  const login = optionValue(args, "--login", "-l") ?? exec?.env.AAD_LOGIN_METHOD;

  if (!plugin || login !== "azurecli") {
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
 * The cloud and the credentials tied to a cluster, from its kubeconfig entry and its Cluster
 * Settings → Cloud. Reads nothing but its arguments: no file, no request. Only the kubeconfig's own
 * credential plugin ties credentials; the user may name others in the settings. Freelens never
 * tries another profile, account or project on its own.
 */
export const resolveCloudTarget = (
  signals: KubeconfigSignals,
  settings: ClusterCloudPreferences = {},
  options: { readonly remoteHost?: string } = {},
): TargetResolution => {
  if (settings.provider === "generic") {
    return { kind: "none", message: "The generic provider is chosen in Cluster Settings → Cloud: no cloud calls." };
  }

  const resolved = awsTarget(signals, settings) ?? gcpTarget(signals, settings) ?? azureTarget(signals, settings);

  if (resolved) {
    if (resolved.kind === "target" && resolved.target.source === "kubeconfig" && options.remoteHost) {
      return noCredentials(
        resolved.target.cloud,
        resolved.target.provider,
        `The kubeconfig's credential plugin runs on ${options.remoteHost}, whose cloud credentials Freelens does not have. Name credentials in Cluster Settings → Cloud to use this computer's.`,
      );
    }

    return resolved;
  }

  const hint = cloudHint(signals);

  if (hint) {
    return noCredentials(
      hint.cloud,
      hint.provider,
      `This cluster runs on ${hint.provider.toUpperCase()}, but its kubeconfig authenticates without the cloud's credential plugin, so no cloud credentials are tied to it. Name them in Cluster Settings → Cloud.`,
    );
  }

  return { kind: "none", message: "No cloud provider detected: Freelens makes no cloud call for this cluster." };
};
