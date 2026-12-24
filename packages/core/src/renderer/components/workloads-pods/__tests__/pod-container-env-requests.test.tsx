/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import asyncFn from "@async-fn/vitest";
import { configMapApiInjectable, secretApiInjectable } from "@freelensapp/kube-api-specifics";
import { ConfigMap, Pod } from "@freelensapp/kube-object";
import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cluster } from "../../../../common/cluster/cluster";
import hostedClusterInjectable from "../../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import storesAndApisCanBeCreatedInjectable from "../../../stores-apis-can-be-created.injectable";
import { renderFor } from "../../test-utils/renderFor";
import { ContainerEnvironment } from "../pod-container-env";

import type { ConfigMapApi, SecretApi } from "@freelensapp/kube-api";
import type { Container, EnvVar } from "@freelensapp/kube-object";

import type { AsyncFnMock } from "@async-fn/vitest";
import type { RenderResult } from "@testing-library/react";

const variablesFrom = (configMapName: string): EnvVar[] =>
  ["a", "b", "c"].map((key) => ({
    name: `${configMapName}-${key}`,
    valueFrom: { configMapKeyRef: { name: configMapName, key } },
  }));

const metadataOf = (kind: string, name: string) => ({
  name,
  namespace: "default",
  resourceVersion: "1",
  selfLink: `/api/v1/namespaces/default/${kind}/${name}`,
  uid: `uid-of-${name}`,
});

const configMapOf = (name: string) =>
  new ConfigMap({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: metadataOf("configmaps", name),
    data: { a: `a of ${name}`, b: `b of ${name}`, c: `c of ${name}` },
  });

describe("requests of <ContainerEnvironment />", () => {
  let getConfigMap: AsyncFnMock<ConfigMapApi["get"]>;
  let getSecret: AsyncFnMock<SecretApi["get"]>;
  let renderEnvironment: (container: Partial<Container>) => RenderResult;

  const requestedConfigMaps = () => getConfigMap.mock.calls.map(([{ name }]) => name);
  const requestedSecrets = () => getSecret.mock.calls.map(([{ name }]) => name);

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(
      hostedClusterInjectable,
      () =>
        new Cluster({
          contextName: "some-context-name",
          id: "some-cluster-id",
          kubeConfigPath: "/some-path-to-a-kubeconfig",
        }),
    );

    getConfigMap = asyncFn();
    getSecret = asyncFn();
    vi.spyOn(di.inject(configMapApiInjectable), "get").mockImplementation(getConfigMap);
    vi.spyOn(di.inject(secretApiInjectable), "get").mockImplementation(getSecret);

    renderEnvironment = (container) => {
      const pod = new Pod({
        apiVersion: "v1",
        kind: "Pod",
        metadata: metadataOf("pods", "some-pod"),
        spec: { containers: [{ name: "app", image: "some-image", ...container }] },
      });

      return renderFor(di)(<ContainerEnvironment pod={pod} container={pod.getContainers()[0]} namespace="default" />);
    };
  });

  describe("given variables from two config maps", () => {
    let result: RenderResult;

    beforeEach(() => {
      result = renderEnvironment({ env: [...variablesFrom("first"), ...variablesFrom("second")] });
    });

    it("requests each config map once", () => {
      expect(requestedConfigMaps()).toEqual(["first", "second"]);
    });

    describe("when the first config map arrives", () => {
      beforeEach(async () => {
        await act(() => getConfigMap.resolveSpecific(([{ name }]) => name === "first", configMapOf("first")));
      });

      it("shows its values, and the references to the other one", () => {
        expect(result.baseElement).toHaveTextContent("first-c : c of first");
        expect(result.baseElement).toHaveTextContent("second-c : configMapKeyRef(second)[c])");
      });

      it("does not request the other one again", () => {
        expect(requestedConfigMaps()).toEqual(["first", "second"]);
      });
    });
  });

  it("requests a config map once when both env and envFrom refer to it", () => {
    renderEnvironment({ env: variablesFrom("first"), envFrom: [{ configMapRef: { name: "first" } }] });

    expect(requestedConfigMaps()).toEqual(["first"]);
  });

  it("requests a secret of envFrom once, and none that only a variable refers to", () => {
    renderEnvironment({
      env: [{ name: "PASSWORD", valueFrom: { secretKeyRef: { name: "of-variable", key: "password" } } }],
      envFrom: [{ secretRef: { name: "of-env-from" } }, { prefix: "OTHER_", secretRef: { name: "of-env-from" } }],
    });

    expect(requestedSecrets()).toEqual(["of-env-from"]);
  });
});
