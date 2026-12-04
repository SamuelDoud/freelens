/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { AuthenticationV1Api, CoreV1Api, KubeConfig } from "@kubernetes/client-node";
import { describe, expect, it, vi } from "vitest";
import { KubeConfigData } from "../../../../common/kube-config";
import { getDiForUnitTesting } from "../../../../main/getDiForUnitTesting";
import requestConnectionFingerprintInjectable from "./request-connection-fingerprint.injectable";

import type { ConnectionFingerprint } from "../common/duplicate-connection";

const makeKubeConfig = (user: Record<string, unknown>, server = "https://a.example:6443") => {
  return new KubeConfigData({
    clusters: [{ name: "c", server, caData: "ca" }] as never,
    users: [{ name: "u", ...user }] as never,
    contexts: [{ name: "ctx", cluster: "c", user: "u" }] as never,
    currentContext: "ctx",
  });
};

interface Answers {
  namespaceUid?: string;
  review?: { username?: string; uid?: string; groups?: string[] };
}

const fingerprint = async (kubeConfig: KubeConfigData, answers: Answers): Promise<ConnectionFingerprint> => {
  const di = getDiForUnitTesting();

  di.unoverride(requestConnectionFingerprintInjectable);

  di.override(loggerInjectionToken, () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }) as never);

  const request = di.inject(requestConnectionFingerprintInjectable);
  const proxyConfig = new KubeConfig();

  vi.spyOn(proxyConfig, "makeApiClient").mockImplementation(((apiClass: unknown) => {
    if (apiClass === CoreV1Api) {
      return {
        readNamespace: async () => {
          if (!answers.namespaceUid) {
            throw new Error("forbidden");
          }

          return { metadata: { uid: answers.namespaceUid } };
        },
      };
    }

    if (apiClass === AuthenticationV1Api) {
      return {
        createSelfSubjectReview: async () => {
          if (!answers.review) {
            throw new Error("not found");
          }

          return { status: { userInfo: answers.review } };
        },
      };
    }

    throw new Error("unexpected api");
  }) as never);

  return request({ proxyConfig, kubeConfig, contextName: "ctx" });
};

describe("request-connection-fingerprint", () => {
  it("identifies the cluster by the UID of kube-system and the user by the self subject review", async () => {
    const a = await fingerprint(makeKubeConfig({ token: "t1" }), {
      namespaceUid: "uid-1",
      review: { username: "alice", groups: ["b", "a"] },
    });
    const sameUserOtherCredential = await fingerprint(makeKubeConfig({ token: "t2" }, "https://other:6443"), {
      namespaceUid: "uid-1",
      review: { username: "alice", groups: ["a", "b"] },
    });

    expect(a.cluster).toBe("uid:uid-1");
    expect(sameUserOtherCredential).toEqual(a);
  });

  it("tells two users of the same cluster apart", async () => {
    const admin = await fingerprint(makeKubeConfig({}), { namespaceUid: "uid-1", review: { username: "admin" } });
    const viewer = await fingerprint(makeKubeConfig({}), { namespaceUid: "uid-1", review: { username: "viewer" } });

    expect(viewer.cluster).toBe(admin.cluster);
    expect(viewer.user).not.toBe(admin.user);
  });

  it("falls back to the address and CA of the server, and to the credentials of the user", async () => {
    const first = await fingerprint(makeKubeConfig({ token: "t1" }), {});
    const again = await fingerprint(makeKubeConfig({ token: "t1" }), {});
    const otherToken = await fingerprint(makeKubeConfig({ token: "t2" }), {});
    const otherServer = await fingerprint(makeKubeConfig({ token: "t1" }, "https://b.example:6443"), {});

    expect(first.cluster).toMatch(/^server:/);
    expect(first.user).toMatch(/^credentials:/);
    expect(again).toEqual(first);
    expect(otherToken.cluster).toBe(first.cluster);
    expect(otherToken.user).not.toBe(first.user);
    expect(otherServer.cluster).not.toBe(first.cluster);
  });

  it("never puts a credential in the fingerprint", async () => {
    const result = await fingerprint(makeKubeConfig({ token: "super-secret-token" }), {});

    expect(JSON.stringify(result)).not.toContain("super-secret-token");
  });
});
