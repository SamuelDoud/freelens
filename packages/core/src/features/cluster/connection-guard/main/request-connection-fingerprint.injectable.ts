/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash, randomUUID } from "node:crypto";
import { loggerInjectionToken } from "@freelensapp/logger";
import { AuthenticationV1Api, CoreV1Api } from "@kubernetes/client-node";
import { getInjectable } from "@ogre-tools/injectable";

import type { KubeConfig } from "@kubernetes/client-node";

import type { KubeConfigData } from "../../../../common/kube-config";
import type { ConnectionFingerprint } from "../common/duplicate-connection";

export interface FingerprintRequest {
  /** The kubeconfig the connection reaches the cluster through, which holds the user's credentials. */
  proxyConfig: KubeConfig;
  /** The kubeconfig of the cluster entry, read for what the cluster and user are when the cluster cannot say. */
  kubeConfig: KubeConfigData;
  contextName: string;
}

/** Never rejects: an identity that cannot be established is unique, so that it never blocks a connection. */
export type RequestConnectionFingerprint = (request: FingerprintRequest) => Promise<ConnectionFingerprint>;

const hash = (...parts: (string | undefined)[]) =>
  createHash("sha256")
    .update(JSON.stringify(parts.map((part) => part ?? "")))
    .digest("hex");

const requestConnectionFingerprintInjectable = getInjectable({
  id: "request-connection-fingerprint",
  instantiate: (di): RequestConnectionFingerprint => {
    const logger = di.inject(loggerInjectionToken);

    const clusterIdentity = async ({ proxyConfig, kubeConfig, contextName }: FingerprintRequest) => {
      try {
        const namespace = await proxyConfig.makeApiClient(CoreV1Api).readNamespace({ name: "kube-system" });

        if (namespace.metadata?.uid) {
          return `uid:${namespace.metadata.uid}`;
        }
      } catch {
        // A user who cannot read kube-system is identified by the address and CA below
      }

      const cluster = kubeConfig.getCluster(kubeConfig.getContextObject(contextName)?.cluster ?? "");

      return cluster ? `server:${hash(cluster.server, cluster.caData, cluster.caFile)}` : `unknown:${randomUUID()}`;
    };

    const userIdentity = async ({ proxyConfig, kubeConfig, contextName }: FingerprintRequest) => {
      try {
        const review = await proxyConfig.makeApiClient(AuthenticationV1Api).createSelfSubjectReview({
          body: { apiVersion: "authentication.k8s.io/v1", kind: "SelfSubjectReview" },
        });
        const info = review.status?.userInfo;

        if (info?.username || info?.uid) {
          return `review:${hash(info.username, info.uid, [...(info.groups ?? [])].sort().join("\n"))}`;
        }
      } catch {
        // Clusters before Kubernetes 1.28 have no SelfSubjectReview: the credentials identify the user instead
      }

      const user = kubeConfig.getUser(kubeConfig.getContextObject(contextName)?.user ?? "");

      if (!user) {
        return `unknown:${randomUUID()}`;
      }

      return `credentials:${hash(
        user.token,
        user.certData,
        user.certFile,
        user.keyData,
        user.keyFile,
        user.username,
        user.password,
        JSON.stringify(user.exec ?? null),
        JSON.stringify(user.authProvider ?? null),
      )}`;
    };

    return async (request) => {
      try {
        const [cluster, user] = await Promise.all([clusterIdentity(request), userIdentity(request)]);

        return { cluster, user };
      } catch (error) {
        logger.warn("[CONNECTION-GUARD]: failed to fingerprint the connection", error);

        return { cluster: `unknown:${randomUUID()}`, user: `unknown:${randomUUID()}` };
      }
    };
  },
});

export default requestConnectionFingerprintInjectable;
