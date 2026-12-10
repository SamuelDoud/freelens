/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import * as verkit from "verkit";

interface Release {
  readonly tag_name?: unknown;
  readonly draft?: unknown;
  readonly prerelease?: unknown;
}

/**
 * The newest release a build should hear of, from GitHub's list of releases: a stable build
 * hears of stable releases only, a prerelease also of newer prereleases.
 */
export const pickLatestRelease = (releases: unknown, currentVersion: string): string | undefined => {
  if (!Array.isArray(releases)) {
    return undefined;
  }

  const currentIsStable = verkit.isValid(currentVersion) && verkit.isStable(currentVersion);
  let latest: string | undefined;

  for (const release of releases as Release[]) {
    if (typeof release?.tag_name !== "string" || release.draft === true) {
      continue;
    }

    const version = release.tag_name.replace(/^v/, "");

    if (!verkit.isValid(version) || (currentIsStable && (release.prerelease === true || !verkit.isStable(version)))) {
      continue;
    }
    if (!latest || verkit.isGreaterThan(version, latest)) {
      latest = version;
    }
  }

  return latest;
};
