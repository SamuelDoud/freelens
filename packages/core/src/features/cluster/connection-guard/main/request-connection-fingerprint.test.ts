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

const refusal = (code: number) => Object.assign(new Error(`status ${code}`), { code });

interface Answers {
  namespaceUid?: string;
  review?: { username?: string; uid?: string; groups?: string[] };
  /** Replaces both answers with a request that never answers and reports the signal it was given. */
  hang?: (signal: AbortSignal | undefined) => void;
  failWith?: Error;
}

const signalOf = (options?: { middleware?: { pre: (context: unknown) => unknown }[] }) => {
  let signal: AbortSignal | undefined;

  options?.middleware?.[0]?.pre({ setSignal: (given: AbortSignal) => (signal = given) });

  return signal;
};

const fingerprint = async (
  kubeConfig: KubeConfigData,
  answers: Answers,
  request: { deadlineMs?: number; signal?: AbortSignal } = {},
): Promise<ConnectionFingerprint> => {
  const di = getDiForUnitTesting();

  di.unoverride(requestConnectionFingerprintInjectable);

  di.override(loggerInjectionToken, () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }) as never);

  const requestFingerprint = di.inject(requestConnectionFingerprintInjectable);
  const proxyConfig = new KubeConfig();

  vi.spyOn(proxyConfig, "makeApiClient").mockImplementation(((apiClass: unknown) => {
    if (apiClass === CoreV1Api) {
      return {
        readNamespace: async (_param: unknown, options?: never) => {
          if (answers.failWith) {
            throw answers.failWith;
          }

          if (answers.hang) {
            answers.hang(signalOf(options));

            return new Promise(() => {});
          }

          if (!answers.namespaceUid) {
            throw refusal(403);
          }

          return { metadata: { uid: answers.namespaceUid } };
        },
      };
    }

    if (apiClass === AuthenticationV1Api) {
      return {
        createSelfSubjectReview: async (_param: unknown, options?: never) => {
          if (answers.hang) {
            answers.hang(signalOf(options));

            return new Promise(() => {});
          }

          if (!answers.review) {
            throw refusal(404);
          }

          return { status: { userInfo: answers.review } };
        },
      };
    }

    throw new Error("unexpected api");
  }) as never);

  return requestFingerprint({ proxyConfig, kubeConfig, contextName: "ctx", ...request });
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

  it("gives an unknown fingerprint once the deadline passes, and aborts its requests", async () => {
    vi.useFakeTimers();

    try {
      const signals: (AbortSignal | undefined)[] = [];
      const pending = fingerprint(
        makeKubeConfig({ token: "t1" }),
        { hang: (signal) => signals.push(signal) },
        { deadlineMs: 5_000 },
      );

      await vi.advanceTimersByTimeAsync(4_999);
      expect(signals.every((signal) => signal && !signal.aborted)).toBe(true);

      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;

      expect(signals).toHaveLength(2);
      expect(signals.every((signal) => signal?.aborted)).toBe(true);
      expect(result.cluster).toMatch(/^unknown:/);
      expect(result.user).toMatch(/^unknown:/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the check when the caller aborts it", async () => {
    const controller = new AbortController();
    const pending = fingerprint(makeKubeConfig({}), { hang: () => {} }, { signal: controller.signal });

    controller.abort();

    const result = await pending;

    expect(result.cluster).toMatch(/^unknown:/);
  });

  it("falls back to address and credentials on a 403, not on a timeout or a network error", async () => {
    const refused = await fingerprint(makeKubeConfig({ token: "t1" }), {});
    const failed = await fingerprint(makeKubeConfig({ token: "t1" }), { failWith: new Error("ECONNRESET") });

    expect(refused.cluster).toMatch(/^server:/);
    expect(failed.cluster).toMatch(/^unknown:/);
    expect(failed.user).toMatch(/^credentials:/);
  });
});
