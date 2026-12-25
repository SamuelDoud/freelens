/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { session } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import clearLocalStorageInjectable from "./clear-local-storage.injectable";

vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  session: { defaultSession: { clearStorageData: vi.fn() } },
}));

describe("clearing the web storage on start", () => {
  const clearStorageData = vi.mocked(session.defaultSession.clearStorageData);

  const start = async () => {
    const di = getDiForUnitTesting();

    di.unoverride(clearLocalStorageInjectable);
    di.permitSideEffects(clearLocalStorageInjectable);

    await di.inject(clearLocalStorageInjectable).run();
  };

  beforeEach(() => {
    clearStorageData.mockReset();
  });

  it("clears everything an origin can store, for every origin, but keeps the cookies", async () => {
    await start();

    expect(clearStorageData.mock.calls).toEqual([
      [{ storages: ["localstorage", "indexdb", "cachestorage", "filesystem", "serviceworkers"] }],
    ]);
  });

  it("does not fail the start when it cannot clear it", async () => {
    clearStorageData.mockRejectedValue(new Error("some-error"));

    await expect(start()).resolves.toBeUndefined();
  });
});
