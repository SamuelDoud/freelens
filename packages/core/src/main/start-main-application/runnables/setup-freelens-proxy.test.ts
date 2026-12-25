/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import fetchInjectable from "../../../common/fetch/fetch.injectable";
import { buildVersionStateInjectable } from "../../../features/vars/build-version/main/init.injectable";
import freelensProxyDispatcherInjectable from "../../fetch/freelens-proxy-dispatcher.injectable";
import freelensProxyInjectable from "../../freelens-proxy/freelens-proxy.injectable";
import lastFreelensProxyPortInjectable from "../../freelens-proxy/last-freelens-proxy-port.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import setupFreelensProxyInjectable from "./setup-freelens-proxy.injectable";

import type { Fetch } from "../../../common/fetch/fetch.injectable";
import type { FreelensProxy } from "../../freelens-proxy/freelens-proxy";

describe("setting up the Freelens proxy", () => {
  const listen = vi.fn(async (_preferredPort?: number) => {});

  const start = async ({ lastPort }: { lastPort: number | undefined }) => {
    const di = getDiForUnitTesting();

    di.unoverride(setupFreelensProxyInjectable);
    di.permitSideEffects(setupFreelensProxyInjectable);
    di.override(buildVersionStateInjectable, () => "1.0.0");
    di.override(freelensProxyDispatcherInjectable, () => (() => undefined) as never);
    di.override(freelensProxyInjectable, () => ({ listen }) as unknown as FreelensProxy);
    di.override(fetchInjectable, () => (async () => Response.json({ version: "1.0.0" })) as unknown as Fetch);
    di.override(lastFreelensProxyPortInjectable, () => ({ get: async () => lastPort, set: async () => {} }));

    await di.inject(setupFreelensProxyInjectable).run();
  };

  beforeEach(() => {
    listen.mockClear();
  });

  it("prefers the port of the last run, so that Chromium finds the renderer's files in its caches", async () => {
    await start({ lastPort: 45678 });

    expect(listen.mock.calls).toEqual([[45678]]);
  });

  it("prefers no port when there is none of a last run", async () => {
    await start({ lastPort: undefined });

    expect(listen.mock.calls).toEqual([[undefined]]);
  });
});
