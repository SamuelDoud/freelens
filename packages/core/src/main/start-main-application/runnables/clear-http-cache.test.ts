/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { session } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { buildVersionStateInjectable } from "../../../features/vars/build-version/main/init.injectable";
import freelensProxyPortInjectable from "../../freelens-proxy/freelens-proxy-port.injectable";
import readFileInjectable from "../../fs/read-file.injectable";
import writeFileInjectable from "../../fs/write-file.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import clearHttpCacheInjectable from "./clear-http-cache.injectable";

vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  session: { defaultSession: { clearCache: vi.fn(async () => {}), clearCodeCaches: vi.fn(async () => {}) } },
}));

describe("clearing the HTTP cache and the code cache on start", () => {
  let files: Map<string, string>;

  const start = async ({ port, version = "1.0.0" }: { port: number; version?: string }) => {
    const di = getDiForUnitTesting();

    di.unoverride(clearHttpCacheInjectable);
    di.permitSideEffects(clearHttpCacheInjectable);
    di.override(directoryForUserDataInjectable, () => "/user-data");
    di.override(buildVersionStateInjectable, () => version);
    di.override(freelensProxyPortInjectable, () => ({ get: () => port, set: () => {} }));
    di.override(readFileInjectable, () => async (path: string) => {
      const content = files.get(path);

      if (content === undefined) throw new Error("ENOENT");

      return content;
    });
    di.override(writeFileInjectable, () => async (path, content) => void files.set(path, String(content)));

    await di.inject(clearHttpCacheInjectable).run();
  };

  const expectCleared = (times: number) => {
    expect(session.defaultSession.clearCache).toHaveBeenCalledTimes(times);
    expect(session.defaultSession.clearCodeCaches).toHaveBeenCalledTimes(times);
  };

  beforeEach(async () => {
    files = new Map();
    vi.clearAllMocks();
    await start({ port: 45678 });
  });

  it("clears them on the first start", () => {
    expectCleared(1);
  });

  it("keeps them while the proxy listens on the same port", async () => {
    await start({ port: 45678 });
    await start({ port: 45678 });

    expectCleared(1);
  });

  it("clears them once when the proxy listens on another port", async () => {
    await start({ port: 56789 });
    await start({ port: 56789 });

    expectCleared(2);
  });

  it("clears them once after an update", async () => {
    await start({ port: 45678, version: "1.0.1" });
    await start({ port: 45678, version: "1.0.1" });

    expectCleared(2);
  });
});
