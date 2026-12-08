/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { URL } from "node:url";
import { observable } from "mobx";
import { describe, expect, it } from "vitest";
import loadKubeconfigInjectable from "../../common/cluster/load-kubeconfig.injectable";
import { loadConfigFromString } from "../../common/kube-helpers";
import clusterApiUrlInjectable from "../../features/cluster/connections/main/api-url.injectable";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import clusterDistributionDetectorInjectable from "./cluster-distribution-detector.injectable";
import requestClusterVersionInjectable from "./request-cluster-version.injectable";

import type { Cluster } from "../../common/cluster/cluster";

const kubeconfig = (server: string, contextName: string, user: string) => `
apiVersion: v1
kind: Config
clusters:
  - name: ${contextName}
    cluster:
      server: ${server}
contexts:
  - name: ${contextName}
    context:
      cluster: ${contextName}
      user: u
users:
  - name: u
    user:
${user}
current-context: ${contextName}
`;

const detect = async (config: string, contextName: string, version: string, preferences: object = {}) => {
  const di = getDiForUnitTesting();
  const { config: loaded } = loadConfigFromString(config);
  const cluster = {
    id: "c",
    contextName: observable.box(contextName),
    knownResources: observable.array([]),
    version: observable.box(version),
    preferences: observable.object(preferences),
  } as unknown as Cluster;

  di.override(requestClusterVersionInjectable, () => async () => version);
  di.override(clusterApiUrlInjectable, () => async () => new URL(loaded.getCluster(contextName)!.server));
  di.override(loadKubeconfigInjectable, () => (async () => loaded) as never);

  return di.inject(clusterDistributionDetectorInjectable).detect(cluster);
};

const awsPlugin = `      exec:
        apiVersion: client.authentication.k8s.io/v1beta1
        command: aws
        args: ["--region", "eu-west-1", "eks", "get-token", "--cluster-name", "prod"]`;

describe("cluster distribution detector", () => {
  it("names EKS from the credential plugin of a renamed context, whatever the version says", async () => {
    expect(await detect(kubeconfig("https://203.0.113.10", "prod", awsPlugin), "prod", "v1.31.4")).toEqual({
      value: "eks",
      accuracy: 90,
    });
  });

  it("names AKS from its API host", async () => {
    const config = kubeconfig("https://x-dns-1.hcp.westeurope.azmk8s.io:443", "aks", "      token: t");

    expect(await detect(config, "aks", "v1.31.2")).toEqual({ value: "aks", accuracy: 85 });
  });

  it("takes the provider chosen in the cluster's settings over what the kubeconfig suggests", async () => {
    const config = kubeconfig("https://203.0.113.10", "prod", awsPlugin);

    expect((await detect(config, "prod", "v1.31.4", { cloud: { provider: "gke" } })).value).toBe("gke");
  });

  it("keeps its own guess for the distributions that are not providers", async () => {
    const config = kubeconfig("https://127.0.0.1:6443", "default", "      token: t");

    expect(await detect(config, "default", "v1.31.4+k3s1")).toEqual({ value: "k3s", accuracy: 80 });
  });
});
