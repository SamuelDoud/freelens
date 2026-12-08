/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { selectProvider } from "../../control-plane/common/detection";
import { aksProvider } from "../../control-plane/providers/aks/common/aks-provider";
import { eksProvider } from "../../control-plane/providers/eks/common/eks-provider";
import { genericProvider } from "../../control-plane/providers/generic/common/generic-provider";
import { gkeProvider } from "../../control-plane/providers/gke/common/gke-provider";
import { detectedCloudOf, resolveCloudTarget as resolveFromDetection } from "./target";

import type { ClusterCloudPreferences } from "./preferences";
import type { KubeconfigSignals } from "./target";

const providers = [genericProvider, eksProvider, gkeProvider, aksProvider];

/** As Freelens resolves it: the control-plane detection first, with the provider chosen in the settings. */
const resolveCloudTarget = (
  signals: KubeconfigSignals,
  settings: ClusterCloudPreferences = {},
  options: { remoteHost?: string } = {},
) =>
  resolveFromDetection(
    detectedCloudOf(
      selectProvider(providers, {
        ...signals,
        apiGroups: [],
        ...(settings.provider ? { choice: settings.provider } : {}),
      }),
    ),
    signals,
    settings,
    options,
  );

const arn = "arn:aws:eks:us-west-2:123456789012:cluster/prod";
const eksServer = "https://ABCDEF0123456789.gr7.us-west-2.eks.amazonaws.com";

/** As `aws eks update-kubeconfig` writes it. */
const eks = (args: string[] = [], env: Record<string, string> = {}): KubeconfigSignals => ({
  server: eksServer,
  contextName: arn,
  clusterName: arn,
  userName: arn,
  exec: { command: "aws", args: ["--region", "us-west-2", "eks", "get-token", "--cluster-name", "prod", ...args], env },
});

const gke: KubeconfigSignals = {
  server: "https://34.1.2.3",
  contextName: "gke_my-project-1_europe-west1-b_web",
  clusterName: "gke_my-project-1_europe-west1-b_web",
  userName: "gke_my-project-1_europe-west1-b_web",
  exec: { command: "/usr/lib/google-cloud-sdk/bin/gke-gcloud-auth-plugin", args: [], env: {} },
};

const kubeadm: KubeconfigSignals = {
  server: "https://192.168.1.10:6443",
  contextName: "kubernetes-admin@kubernetes",
  clusterName: "kubernetes",
  userName: "kubernetes-admin",
};

describe("the credentials tied to a cluster", () => {
  it("are the profile and region of the kubeconfig's aws eks get-token", () => {
    expect(resolveCloudTarget(eks(["--profile", "work"]))).toEqual({
      kind: "target",
      target: {
        cloud: "aws",
        provider: "eks",
        clusterName: "prod",
        region: "us-west-2",
        partition: "aws",
        account: "123456789012",
        profile: "work",
        source: "kubeconfig",
        tiedBy: "aws eks get-token, profile work",
      },
    });
  });

  it("take the profile from the plugin's environment, as AWS_PROFILE", () => {
    const resolved = resolveCloudTarget(eks([], { AWS_PROFILE: "from-env", AWS_CONFIG_FILE: "/work/aws-config" }));

    expect(resolved).toMatchObject({ target: { profile: "from-env", configFile: "/work/aws-config" } });
  });

  it("fall back to the SDK's default chain only when the kubeconfig names no profile", () => {
    const resolved = resolveCloudTarget(eks());

    expect(resolved.kind).toBe("target");
    expect(resolved).not.toHaveProperty("target.profile");
    expect(resolved).toMatchObject({ target: { tiedBy: "aws eks get-token, default profile" } });
  });

  it("assume the plugin's role", () => {
    expect(resolveCloudTarget(eks(["--role-arn", "arn:aws:iam::123456789012:role/viewer"]))).toMatchObject({
      target: { roleArn: "arn:aws:iam::123456789012:role/viewer" },
    });
  });

  it("are aws-iam-authenticator's cluster id and role", () => {
    const signals: KubeconfigSignals = {
      ...eks(),
      exec: {
        command: "aws-iam-authenticator",
        args: ["token", "-i", "prod", "-r", "arn:aws:iam::1:role/r"],
        env: { AWS_PROFILE: "p" },
      },
    };

    expect(resolveCloudTarget(signals)).toMatchObject({
      target: { clusterName: "prod", region: "us-west-2", profile: "p", roleArn: "arn:aws:iam::1:role/r" },
    });
  });

  it("are none for a cluster that signs in with a token, even on EKS: never a guess", () => {
    expect(resolveCloudTarget({ ...eks(), exec: undefined })).toMatchObject({
      kind: "unavailable",
      cloud: "aws",
      unavailable: { reason: "no-credentials" },
    });
  });

  it("are aws-vault's profile when the plugin runs aws eks get-token inside aws-vault exec", () => {
    const wrapped: KubeconfigSignals = {
      ...eks(),
      exec: {
        command: "aws-vault",
        args: ["exec", "work", "--", "aws", "eks", "get-token", "--cluster-name", "prod"],
        env: {},
      },
    };

    expect(resolveCloudTarget(wrapped)).toMatchObject({
      kind: "target",
      target: {
        profile: "work",
        clusterName: "prod",
        region: "us-west-2",
        credentialWrapper: "aws-vault",
        tiedBy: "aws eks get-token via aws-vault, profile work",
      },
    });
  });

  it("are the profile of env and sh -c wrappers, and of granted's assume", () => {
    const withExec = (command: string, args: string[]): KubeconfigSignals => ({
      ...eks(),
      exec: { command, args, env: {} },
    });

    expect(
      resolveCloudTarget(withExec("env", ["AWS_PROFILE=ops", "aws", "eks", "get-token", "--cluster-name", "prod"])),
    ).toMatchObject({ target: { profile: "ops", tiedBy: "aws eks get-token via env, profile ops" } });
    expect(
      resolveCloudTarget(withExec("bash", ["-c", "aws --profile ops eks get-token --cluster-name prod"])),
    ).toMatchObject({ target: { profile: "ops" } });
    expect(
      resolveCloudTarget(withExec("assume", ["ops", "--exec", "aws eks get-token --cluster-name prod"])),
    ).toMatchObject({ target: { profile: "ops", credentialWrapper: "granted" } });
  });

  it("are none behind a wrapper Freelens does not recognise, and the message names it", () => {
    const wrapped: KubeconfigSignals = {
      ...eks(),
      exec: { command: "/opt/corp/bin/corp-login", args: ["prod", "--", "aws", "eks", "get-token"], env: {} },
    };

    expect(resolveCloudTarget(wrapped)).toMatchObject({
      kind: "unavailable",
      unavailable: {
        reason: "no-credentials",
        message:
          "No AWS credentials are tied to this cluster: its kubeconfig signs in with `corp-login`, which Freelens does not recognise as `aws eks get-token`. Pick an AWS profile in Cluster Settings → Cloud.",
      },
    });
  });

  it("are what the user named in Cluster Settings, for a cluster whose kubeconfig ties none", () => {
    expect(resolveCloudTarget({ ...eks(), exec: undefined }, { aws: { profile: "picked" } })).toMatchObject({
      kind: "target",
      target: { profile: "picked", clusterName: "prod", region: "us-west-2", source: "settings" },
    });
  });

  it("are nothing at all on a kubeadm cluster: no cloud, nothing wrong", () => {
    expect(resolveCloudTarget(kubeadm)).toEqual({
      kind: "none",
      message: "No cloud provider detected: Freelens makes no cloud call for this cluster.",
    });
  });

  it("are nothing when the generic provider is chosen", () => {
    expect(resolveCloudTarget(eks(), { provider: "generic" })).toMatchObject({ kind: "none" });
  });

  it("are the gcloud account of gke-gcloud-auth-plugin, with the project, location and cluster of the context's name", () => {
    expect(
      resolveCloudTarget({ ...gke, exec: { ...gke.exec!, env: { CLOUDSDK_CORE_ACCOUNT: "me@example.com" } } }),
    ).toEqual({
      kind: "target",
      target: {
        cloud: "gcp",
        provider: "gke",
        project: "my-project-1",
        location: "europe-west1-b",
        clusterName: "web",
        applicationDefault: false,
        env: { CLOUDSDK_CORE_ACCOUNT: "me@example.com" },
        pluginDirectory: "/usr/lib/google-cloud-sdk/bin",
        source: "kubeconfig",
        tiedBy: "gke-gcloud-auth-plugin, account me@example.com",
      },
    });
  });

  it("are Application Default Credentials when the plugin uses them", () => {
    expect(
      resolveCloudTarget({ ...gke, exec: { ...gke.exec!, args: ["--use_application_default_credentials"] } }),
    ).toMatchObject({ target: { applicationDefault: true } });
  });

  it("need the project from the settings when the GKE context was renamed", () => {
    const renamed = { ...gke, contextName: "web", clusterName: "web", userName: "web" };

    expect(resolveCloudTarget(renamed)).toMatchObject({
      kind: "unavailable",
      unavailable: { reason: "no-credentials" },
    });
    expect(resolveCloudTarget(renamed, { gcp: { project: "my-project-1" } })).toMatchObject({
      kind: "target",
      target: { project: "my-project-1" },
    });
  });

  it("are the Azure CLI's account for kubelogin --login azurecli, and nothing for its other modes", () => {
    const aks = (login: string): KubeconfigSignals => ({
      server: "https://web-dns-1.hcp.westeurope.azmk8s.io:443",
      contextName: "web",
      clusterName: "web",
      userName: "clusterUser_rg_web",
      exec: {
        command: "kubelogin",
        args: ["get-token", "--login", login, "--server-id", "6dae42f8-4368-4678-94ff-3960e28e3630"],
        env: {},
      },
    });

    expect(resolveCloudTarget(aks("azurecli"))).toMatchObject({ kind: "target", target: { cloud: "azure" } });
    expect(resolveCloudTarget(aks("devicecode"))).toMatchObject({ kind: "unavailable" });
  });

  it("are not this computer's when the cluster's proxy runs on another", () => {
    expect(resolveCloudTarget(eks(["--profile", "work"]), {}, { remoteHost: "me@devvm" })).toMatchObject({
      kind: "unavailable",
      unavailable: { reason: "no-credentials" },
    });
  });
});
