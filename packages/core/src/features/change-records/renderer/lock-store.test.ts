/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { autorun } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import changeSettingsInjectable from "./change-settings.injectable";
import changeKubeAccessInjectable from "./kube-access.injectable";
import lockStoreInjectable from "./lock-store.injectable";
import { fakeApiServer } from "./test-utils/fake-api-server";

import type { ChangeSettings } from "./change-settings.injectable";
import type { LockStore } from "./lock-store.injectable";

const start = Date.parse("2026-01-02T10:00:00Z");
const alex = { user: "alex", via: "user", host: "desk" };

describe("the store of the locks", () => {
  let server: ReturnType<typeof fakeApiServer>;
  let store: LockStore;
  let seen: string[][];
  let stop: () => void;

  const lockNamespace = (name: string, durationSeconds: number) =>
    store.leases.take({
      target: { apiVersion: "v1", kind: "Namespace", name },
      holder: alex,
      durationSeconds,
      reason: "",
    });
  const reads = () => server.requests.filter(({ method, path }) => method === "GET" && path.endsWith("/v1/leases"));

  beforeEach(async () => {
    vi.useFakeTimers({ now: start });
    server = fakeApiServer();

    const di = getDiForUnitTesting();

    di.override(changeKubeAccessInjectable, () => server.kube);
    di.override(
      changeSettingsInjectable,
      () => ({ clusterScopedNamespace: () => "default" }) as Partial<ChangeSettings> as ChangeSettings,
    );
    store = di.inject(lockStoreInjectable);
    seen = [];
    // What a row of a list does: it renders again whenever this runs again.
    stop = autorun(() => seen.push(store.live().map((lock) => lock.target.name)));
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("tells no one about the reads that find no locks", async () => {
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(reads()).toHaveLength(16);
    expect(seen).toEqual([[]]);
  });

  it("tells about a lock once, however often it is read again as it was", async () => {
    await lockNamespace("shop", 3600);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(seen).toEqual([[], ["shop"]]);
  });

  it("tells when a lock is renewed, runs out or is released", async () => {
    await lockNamespace("shop", 3600);
    const other = await lockNamespace("other", 60);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen.at(-1)).toEqual(["shop", "other"]);

    await lockNamespace("shop", 7200);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen).toHaveLength(3);
    expect(store.live()[0].expiresAt).toBe(start + 20_000 + 7_200_000);

    // The lease of a lock that ran out stays in the cluster as it was: only the time changed.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen.at(-1)).toEqual(["shop"]);
    expect(store.all().map((lock) => lock.leaseName)).toContain(other.leaseName);

    await store.leases.release(store.live()[0]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen.at(-1)).toEqual([]);
    expect(seen).toHaveLength(5);
  });
});
