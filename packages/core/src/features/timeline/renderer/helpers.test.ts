/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { decodeHelmRelease, describeHelmRevision, loadHelmRevisionDetail } from "./helm-release-detail";
import { findingTime, timelineObjectOf } from "./open-timeline.injectable";

/** A release as Helm stores it in a Secret's data. */
const helmSecretData = (release: object) =>
  Buffer.from(gzipSync(Buffer.from(JSON.stringify(release))).toString("base64")).toString("base64");

const release = (version: string, config: object) => ({
  chart: { metadata: { name: "payments", version, appVersion: "2.14" } },
  info: { description: "Upgrade complete" },
  config,
});

describe("Helm release detail", () => {
  it("decodes the payload of a release Secret", async () => {
    expect(await decodeHelmRelease(helmSecretData(release("1.2.0", {})))).toMatchObject({
      chart: { metadata: { version: "1.2.0" } },
    });
  });

  it("refuses a release that unpacks past the cap", async () => {
    const bomb = Buffer.from(gzipSync(Buffer.alloc(64 * 1024 * 1024, "a")).toString("base64")).toString("base64");

    await expect(decodeHelmRelease(bomb)).rejects.toThrow(/too large when unpacked/i);
  });

  it("describes a revision by its chart and the paths of the values that changed, not their values", () => {
    const text = describeHelmRevision(
      release("1.3.0", { image: { tag: "v2.14" }, db: { password: "new-secret" } }),
      release("1.2.0", { image: { tag: "v2.13" }, db: { password: "old-secret" } }),
    ).join("\n");

    expect(text).toBe(
      "chart: payments-1.2.0 (app 2.14) → payments-1.3.0 (app 2.14)\ndescription: Upgrade complete\nvalues changed: image.tag, db.password",
    );
    expect(text).not.toContain("secret");
  });

  it("reads only the revision opened and the one before it", async () => {
    const get = vi.fn(async (path: string) => ({
      data: { release: helmSecretData(release(path.endsWith(".v7") ? "1.3.0" : "1.2.0", {})) },
    }));
    const text = await loadHelmRevisionDetail(get, {
      id: "helm:shop/payments:7",
      time: "2026-12-04T11:00:00Z",
      kind: "helm",
      severity: "info",
      object: { apiVersion: "helm.sh/v3", kind: "HelmRelease", namespace: "shop", name: "payments" },
      summary: "Helm release payments revision 7: deployed",
      source: "cluster",
    });

    expect(get.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.payments.v6",
      "/api/v1/namespaces/shop/secrets/sh.helm.release.v1.payments.v7",
    ]);
    expect(text).toContain("chart: payments-1.2.0 (app 2.14) → payments-1.3.0 (app 2.14)");
  });
});

describe("What changed before a finding", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");

  it("ends at the time the finding's evidence names, or now", () => {
    expect(findingTime({ evidence: "api 2026-12-04T11:40:00Z", message: "OOMKilled" }, now)).toBe(
      Date.parse("2026-12-04T11:40:00Z"),
    );
    expect(findingTime({ message: "No pod matches app=x" }, now)).toBe(now);
  });

  it("opens the object's timeline, its namespace's for another kind, and none for a node", () => {
    const finding = { kind: "Pod", namespace: "shop", name: "p", selfLink: "/api/v1/namespaces/shop/pods/p" };

    expect(timelineObjectOf(finding)).toEqual({ object: finding, selfLink: finding.selfLink });
    expect(timelineObjectOf({ ...finding, kind: "Service" })).toEqual({
      object: { kind: "Namespace", name: "shop" },
      selfLink: "/api/v1/namespaces/shop",
    });
    expect(timelineObjectOf({ kind: "Node", name: "n", selfLink: "/api/v1/nodes/n" })).toBeUndefined();
  });
});
