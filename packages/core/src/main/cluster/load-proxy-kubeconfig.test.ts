/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import http2 from "node:http2";
import { setTimeout as delay } from "node:timers/promises";
import { AuthorizationV1Api, Watch } from "@kubernetes/client-node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import freelensProxyCertificateInjectable from "../../common/certificate/freelens-proxy-certificate.injectable";
import fetchInjectable from "../../common/fetch/fetch.injectable";
import createKubeJsonApiForClusterInjectable from "../../common/k8s-api/create-kube-json-api-for-cluster.injectable";
import { cast } from "../../test-utils/cast";
import { testCertificate } from "../../test-utils/test-certificate";
import lensFetchInjectable from "../fetch/lens-fetch.injectable";
import undiciFetchInjectable from "../fetch/undici-fetch.injectable";
import freelensProxyPortInjectable from "../freelens-proxy/freelens-proxy-port.injectable";
import freelensProxyTokenInjectable from "../freelens-proxy/freelens-proxy-token.injectable";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import k8sRequestInjectable from "../k8s-request.injectable";
import { KubeConfigData } from "../kube-config";
import loadConfigFromFileInjectable from "../kube-helpers/load-config-from-file.injectable";
import kubeconfigManagerInjectable from "../kubeconfig-manager/kubeconfig-manager.injectable";
import loadProxyKubeconfigInjectable from "./load-proxy-kubeconfig.injectable";
import type { AddressInfo, Socket } from "node:net";

import type { DiContainer } from "@ogre-tools/injectable";

import type { Cluster } from "../../common/cluster/cluster";
import type { KubeconfigManager } from "../kubeconfig-manager/kubeconfig-manager";
import type { LoadProxyKubeconfig } from "./load-proxy-kubeconfig.injectable";

describe("loading the proxy kubeconfig of a cluster", () => {
  let server: http2.Http2SecureServer;
  let connections: Set<Socket>;
  let openedConnections: number;
  let authorizations: Set<string | undefined>;
  let token: string;
  let di: DiContainer;
  let loadProxyKubeconfig: LoadProxyKubeconfig;

  beforeEach(async () => {
    connections = new Set();
    openedConnections = 0;
    authorizations = new Set();

    // As freelens-proxy, it answers HTTP/2 and falls back to HTTP/1.1.
    server = http2.createSecureServer(
      { key: testCertificate.private, cert: testCertificate.cert, allowHTTP1: true },
      (req, res) => {
        authorizations.add(req.headers.authorization);

        if (req.url.includes("watch=true")) {
          res.write(`${JSON.stringify({ type: "ADDED", object: { metadata: { name: "some-pod" } } })}\n`);
        } else {
          req.resume();
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ status: { resourceRules: [], nonResourceRules: [], incomplete: false } }));
        }
      },
    );
    server.on("connection", (socket: Socket) => {
      openedConnections++;
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const { port } = server.address() as AddressInfo;

    di = getDiForUnitTesting();
    di.override(freelensProxyCertificateInjectable, () => ({ get: () => testCertificate, set: () => {} }));
    di.override(kubeconfigManagerInjectable, () =>
      cast<KubeconfigManager>({ ensurePath: async () => "/some-proxy-kubeconfig" }),
    );
    di.override(loadConfigFromFileInjectable, () => async () => ({
      error: undefined,
      config: new KubeConfigData({
        currentContext: "some-context",
        clusters: [
          {
            name: "some-context",
            server: `https://127.0.0.1:${port}/some-cluster-id`,
            caData: Buffer.from(testCertificate.cert).toString("base64"),
            skipTLSVerify: false,
          },
        ],
        users: [{ name: "proxy", exec: { command: "/some-credential-plugin", args: ["credential"] } }],
        contexts: [{ name: "some-context", cluster: "some-context", user: "proxy" }],
      }),
    }));

    token = di.inject(freelensProxyTokenInjectable).value;
    loadProxyKubeconfig = di.inject(loadProxyKubeconfigInjectable, { id: "some-cluster-id" } as Cluster);
  });

  afterEach(async () => {
    for (const socket of connections) {
      socket.destroy();
    }

    await new Promise((resolve) => server.close(resolve));
  });

  const reviewRules = async (namespace: string) => {
    const api = (await loadProxyKubeconfig()).makeApiClient(AuthorizationV1Api);

    return api.createSelfSubjectRulesReview({ body: { spec: { namespace } } });
  };

  const watchPods = async () => {
    const watch = new Watch(await loadProxyKubeconfig());
    let controller: Promise<AbortController> | undefined;
    const watchedPod = await new Promise((resolve) => {
      controller = watch.watch(
        "/api/v1/pods",
        {},
        (_type, pod) => resolve(pod.metadata.name),
        () => {},
      );
    });

    return { watchedPod, controller: (await controller) as AbortController };
  };

  it("sends the requests of its clients with the token of freelens-proxy", async () => {
    const { status } = await reviewRules("some-namespace");

    expect(status?.incomplete).toBe(false);
    expect([...authorizations]).toEqual([`Bearer ${token}`]);
  });

  it("sends the requests of its clients over one connection", async () => {
    await Promise.all(["first", "second", "third"].map(reviewRules));
    await reviewRules("fourth");

    expect(openedConnections).toBe(1);
  });

  it("sends a watch over that connection, which outlives the end of the watch", async () => {
    const { watchedPod, controller } = await watchPods();

    controller.abort();
    await reviewRules("some-namespace");

    expect(watchedPod).toBe("some-pod");
    expect(openedConnections).toBe(1);
  });

  // A node shell watches its pod for as long as the pod takes to start. The other requests of main to freelens-proxy
  // name the cluster in a Host header or go without one, and undici opens a new connection when that changes, but only
  // once every request on the old one is done.
  it("does not hold up the other requests to freelens-proxy during a watch", async () => {
    di.unoverride(fetchInjectable);
    di.permitSideEffects(undiciFetchInjectable);
    di.unoverride(lensFetchInjectable);
    di.permitSideEffects(lensFetchInjectable);
    di.inject(freelensProxyPortInjectable).set((server.address() as AddressInfo).port);

    const k8sRequest = di.inject(k8sRequestInjectable);
    const { controller } = await watchPods();
    const answers = Promise.all([
      di.inject(createKubeJsonApiForClusterInjectable)("some-cluster-id").get("/some-node"),
      k8sRequest({ id: "some-other-cluster-id" }, "/version"),
      reviewRules("some-namespace"),
    ]);

    expect(await Promise.race([answers.then(() => "answered"), delay(2_000, "held up")])).toBe("answered");
    expect(controller.signal.aborted).toBe(false);

    controller.abort();
  });
});
