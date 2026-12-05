/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash, randomUUID } from "node:crypto";
import { loggerInjectionToken } from "@freelensapp/logger";
import { AuthenticationV1Api, CoreV1Api, Observable } from "@kubernetes/client-node";
import { getInjectable } from "@ogre-tools/injectable";

import type { ConfigurationOptions, KubeConfig } from "@kubernetes/client-node";

import type { KubeConfigData } from "../../../../common/kube-config";
import type { ConnectionFingerprint } from "../common/duplicate-connection";

export interface FingerprintRequest {
  /** The kubeconfig the connection reaches the cluster through, which holds the user's credentials. */
  proxyConfig: KubeConfig;
  /** The kubeconfig of the cluster entry, read for what the cluster and user are when the cluster cannot say. */
  kubeConfig: KubeConfigData;
  contextName: string;
  /** Ends the check early, as if its deadline had passed. */
  signal?: AbortSignal;
  /** How long the check may take altogether. */
  deadlineMs?: number;
}

export const defaultFingerprintDeadlineMs = 5_000;

/**
 * Never rejects and never takes longer than its deadline: an identity that cannot be established is unique, so
 * that it never blocks a connection. A cluster that does not answer in time lets a duplicate through.
 */
export type RequestConnectionFingerprint = (request: FingerprintRequest) => Promise<ConnectionFingerprint>;

const hash = (...parts: (string | undefined)[]) =>
  createHash("sha256")
    .update(JSON.stringify(parts.map((part) => part ?? "")))
    .digest("hex");

const abortWith = (signal: AbortSignal): ConfigurationOptions => ({
  middleware: [
    {
      pre: (context) => {
        context.setSignal(signal);

        return new Observable(Promise.resolve(context));
      },
      post: (context) => new Observable(Promise.resolve(context)),
    },
  ],
  middlewareMergeStrategy: "append",
});

/** The server answered that it will not say or does not have the resource, as opposed to not answering. */
const isRefusal = (error: unknown) => {
  const code = (error as { code?: unknown } | undefined)?.code;

  return code === 403 || code === 404;
};

const requestConnectionFingerprintInjectable = getInjectable({
  id: "request-connection-fingerprint",
  instantiate: (di): RequestConnectionFingerprint => {
    const logger = di.inject(loggerInjectionToken);

    const clusterIdentity = async (
      { proxyConfig, kubeConfig, contextName }: FingerprintRequest,
      signal: AbortSignal,
    ) => {
      try {
        const namespace = await proxyConfig
          .makeApiClient(CoreV1Api)
          .readNamespace({ name: "kube-system" }, abortWith(signal));

        if (namespace.metadata?.uid) {
          return `uid:${namespace.metadata.uid}`;
        }
      } catch (error) {
        // A user who cannot read kube-system is identified by the address and CA below
        if (!isRefusal(error)) {
          return `unknown:${randomUUID()}`;
        }
      }

      const cluster = kubeConfig.getCluster(kubeConfig.getContextObject(contextName)?.cluster ?? "");

      return cluster ? `server:${hash(cluster.server, cluster.caData, cluster.caFile)}` : `unknown:${randomUUID()}`;
    };

    const userIdentity = async ({ proxyConfig, kubeConfig, contextName }: FingerprintRequest, signal: AbortSignal) => {
      try {
        const review = await proxyConfig
          .makeApiClient(AuthenticationV1Api)
          .createSelfSubjectReview(
            { body: { apiVersion: "authentication.k8s.io/v1", kind: "SelfSubjectReview" } },
            abortWith(signal),
          );
        const info = review.status?.userInfo;

        if (info?.username || info?.uid) {
          return `review:${hash(info.username, info.uid, [...(info.groups ?? [])].sort().join("\n"))}`;
        }
      } catch (error) {
        // Clusters before Kubernetes 1.28 have no SelfSubjectReview: the credentials identify the user instead
        if (!isRefusal(error)) {
          return `unknown:${randomUUID()}`;
        }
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
      const { deadlineMs = defaultFingerprintDeadlineMs } = request;
      const deadline = new AbortController();
      const abort = () => deadline.abort();
      const timer = setTimeout(abort, deadlineMs);

      if (request.signal?.aborted) {
        abort();
      }

      request.signal?.addEventListener("abort", abort, { once: true });

      // A client that ignores the signal must not hold the connection either
      const ended = new Promise<"ended">((resolve) => {
        deadline.signal.addEventListener("abort", () => resolve("ended"), { once: true });
      });

      try {
        const identity = Promise.all([
          clusterIdentity(request, deadline.signal),
          userIdentity(request, deadline.signal),
        ]);
        const result = await Promise.race([identity, ended]);

        if (result === "ended") {
          identity.catch(() => {});
          logger.warn("[CONNECTION-GUARD]: the duplicate connection check timed out, connecting anyway");

          return { cluster: `unknown:${randomUUID()}`, user: `unknown:${randomUUID()}` };
        }

        return { cluster: result[0], user: result[1] };
      } catch (error) {
        logger.warn("[CONNECTION-GUARD]: failed to fingerprint the connection", error);

        return { cluster: `unknown:${randomUUID()}`, user: `unknown:${randomUUID()}` };
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", abort);
        deadline.abort();
      }
    };
  },
});

export default requestConnectionFingerprintInjectable;
