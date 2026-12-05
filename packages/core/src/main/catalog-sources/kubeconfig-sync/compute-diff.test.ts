/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { ObservableMap, runInAction } from "mobx";
import { beforeEach, describe, expect, it } from "vitest";
import directoryForKubeConfigsInjectable from "../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { connectionFingerprintMetadataKey } from "../../../features/cluster/connection-guard/common/duplicate-connection";
import getClusterByIdInjectable from "../../../features/cluster/storage/common/get-by-id.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import computeKubeconfigDiffInjectable from "./compute-diff.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

import type { CatalogEntity } from "../../../common/catalog";
import type { Cluster } from "../../../common/cluster/cluster";
import type { ComputeKubeconfigDiff } from "./compute-diff.injectable";

const kubeconfig = (server: string, token = "some-token") => `apiVersion: v1
kind: Config
clusters:
  - name: some-cluster
    cluster:
      server: ${server}
contexts:
  - name: some-context
    context:
      cluster: some-cluster
      user: some-user
current-context: some-context
users:
  - name: some-user
    user:
      token: ${token}
`;

describe("the fingerprint of a connection when the kubeconfig changes", () => {
  let di: DiContainer;
  let computeDiff: ComputeKubeconfigDiff;
  let source: ObservableMap<string, [Cluster, CatalogEntity]>;
  let known: Map<string, Cluster>;

  const sync = (contents: string) => computeDiff(contents, source, "/home/me/.kube/config");
  const cluster = () => source.get("some-context")![0];
  const connect = async () => {
    // What a connection stores: the fingerprint, with the identity of the context it was learned for
    const { contextIdentity } = await import("../../../features/cluster/connection-guard/main/context-identity");
    const { loadConfigFromString } = await import("../../../common/kube-helpers");
    const { config } = loadConfigFromString(kubeconfigNow);

    runInAction(() => {
      cluster().metadata[connectionFingerprintMetadataKey] = {
        cluster: "uid:a",
        user: "review:b",
        identity: contextIdentity(config, "some-context"),
      };
    });
  };
  let kubeconfigNow = "";

  beforeEach(() => {
    di = getDiForUnitTesting();
    di.override(directoryForUserDataInjectable, () => "/some-user-data");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    known = new Map();
    di.override(getClusterByIdInjectable, () => (id: string) => known.get(id));
    computeDiff = di.inject(computeKubeconfigDiffInjectable);
    source = new ObservableMap();
    kubeconfigNow = kubeconfig("https://a.example.test:6443");
    sync(kubeconfigNow);
  });

  it("a changed server drops the stored fingerprint, an unchanged file keeps it, and so does a restart with the same file", async () => {
    await connect();

    sync(kubeconfigNow);
    expect(cluster().metadata[connectionFingerprintMetadataKey]).toBeDefined();

    // a restart: the cluster comes from storage, the file is the same
    const stored = cluster();

    known.set(stored.id, stored);
    source = new ObservableMap();
    sync(kubeconfigNow);
    expect(cluster().metadata[connectionFingerprintMetadataKey]).toBeDefined();

    sync(kubeconfig("https://b.example.test:6443"));
    expect(cluster().metadata[connectionFingerprintMetadataKey]).toBeUndefined();
  });

  it("drops it when the user's credentials change, and when a restart finds the context repointed", async () => {
    await connect();

    sync(kubeconfig("https://a.example.test:6443", "another-token"));
    expect(cluster().metadata[connectionFingerprintMetadataKey]).toBeUndefined();

    await connect();
    known.set(cluster().id, cluster());
    source = new ObservableMap();
    sync(kubeconfig("https://elsewhere.example.test:6443"));

    expect(cluster().metadata[connectionFingerprintMetadataKey]).toBeUndefined();
  });

  it("relearns a fingerprint kept without an identity, as an earlier release wrote it", () => {
    runInAction(() => {
      cluster().metadata[connectionFingerprintMetadataKey] = { cluster: "uid:a", user: "review:b" };
    });

    sync(kubeconfigNow);

    expect(cluster().metadata[connectionFingerprintMetadataKey]).toBeUndefined();
  });
});
