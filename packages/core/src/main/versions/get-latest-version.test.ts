/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { runInAction } from "mobx";
import { describe, expect, it, vi } from "vitest";
import directoryForUserDataInjectable from "../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import userPreferencesStateInjectable from "../../features/user-preferences/common/state.injectable";
import { buildVersionInitializable } from "../../features/vars/build-version/common/token";
import proxyFetchInjectable from "../fetch/proxy-fetch.injectable";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import getLatestVersionInjectable, { releasesApiUrl } from "./get-latest-version.injectable";
import latestReleaseInjectable from "./latest-release.injectable";
import { pickLatestRelease } from "./pick-latest-release";

import type { ProxyFetch } from "../fetch/proxy-fetch.injectable";

const releases = [
  { tag_name: "v2.11.0-rc.1", prerelease: true, draft: false },
  { tag_name: "v2.10.0", prerelease: false, draft: false },
  { tag_name: "v2.12.0", prerelease: false, draft: true },
  { tag_name: "v2.9.0", prerelease: false, draft: false },
  { tag_name: "not-a-version", prerelease: false, draft: false },
];

const setUp = (proxyFetch: ProxyFetch, buildVersion = "2.9.0") => {
  const di = getDiForUnitTesting();

  di.override(directoryForUserDataInjectable, () => "/some-user-data");

  di.override(proxyFetchInjectable, () => proxyFetch);
  di.override(buildVersionInitializable.stateToken, () => buildVersion);

  return di;
};

describe("pickLatestRelease", () => {
  it("tells a stable build of stable releases only, never of drafts", () => {
    expect(pickLatestRelease(releases, "2.9.0")).toBe("2.10.0");
  });

  it("tells a prerelease build of newer prereleases too", () => {
    expect(pickLatestRelease(releases, "2.11.0-rc.0")).toBe("2.11.0-rc.1");
  });

  it("knows nothing from what is not a list", () => {
    expect(pickLatestRelease({ message: "rate limited" }, "2.9.0")).toBeUndefined();
  });
});

describe("getLatestVersion", () => {
  it("asks GitHub for the fork's releases, without credentials", async () => {
    const proxyFetch = vi.fn(async () => ({ status: 200, json: async () => releases }) as Response);
    const getLatestVersion = setUp(proxyFetch).inject(getLatestVersionInjectable);

    expect(await getLatestVersion()).toBe("2.10.0");
    expect(proxyFetch).toHaveBeenCalledWith(releasesApiUrl, expect.anything());

    const headers = (proxyFetch.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers;

    expect(releasesApiUrl).toContain("api.github.com/repos/SamuelDoud/freelens/releases");
    expect(headers["User-Agent"]).toBe("Freelens/2.9.0");
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("authorization");
  });

  it("names the cause of a failed fetch", async () => {
    const getLatestVersion = setUp(async () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:1080") });
    }).inject(getLatestVersionInjectable);

    await expect(getLatestVersion()).rejects.toThrow(
      "Failed to fetch latest version: fetch failed: connect ECONNREFUSED 127.0.0.1:1080",
    );
  });

  it("names the status of an unsuccessful response", async () => {
    const getLatestVersion = setUp(async () => ({ status: 403, statusText: "rate limit exceeded" }) as Response).inject(
      getLatestVersionInjectable,
    );

    await expect(getLatestVersion()).rejects.toThrow("Failed to fetch latest version: 403: rate limit exceeded");
  });
});

describe("latestRelease", () => {
  it("asks GitHub at most once a day, and tells what it knows without asking", async () => {
    const proxyFetch = vi.fn(async () => ({ status: 200, json: async () => releases }) as Response);
    const di = setUp(proxyFetch);

    runInAction(() => {
      di.inject(userPreferencesStateInjectable).checkForNewVersions = true;
    });

    const latestRelease = di.inject(latestReleaseInjectable);

    expect(await latestRelease.refreshIfStale()).toBe("2.10.0");
    expect(await latestRelease.refreshIfStale()).toBe("2.10.0");
    expect(await latestRelease.known()).toBe("2.10.0");
    expect(proxyFetch).toHaveBeenCalledTimes(1);
  });

  it("asks nothing and knows nothing when checking for new versions is off", async () => {
    const proxyFetch = vi.fn(async () => ({ status: 200, json: async () => releases }) as Response);
    const di = setUp(proxyFetch);

    runInAction(() => {
      di.inject(userPreferencesStateInjectable).checkForNewVersions = false;
    });

    const latestRelease = di.inject(latestReleaseInjectable);

    expect(await latestRelease.refreshIfStale()).toBeUndefined();
    expect(await latestRelease.known()).toBeUndefined();
    expect(proxyFetch).not.toHaveBeenCalled();
  });
});
