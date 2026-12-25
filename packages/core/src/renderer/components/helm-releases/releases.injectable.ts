/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import assert from "node:assert";
import { prefixedLoggerInjectable } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { sortBy } from "es-toolkit";
import { asyncComputed } from "../../../common/utils/async-computed";
import requestListHelmReleasesInjectable from "../../../features/helm-releases/renderer/request-list-helm-releases.injectable";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterIdInjectable from "../../cluster-frame-context/hosted-cluster-id.injectable";
import releaseObjectsInjectable from "./release-objects/release-objects.injectable";
import { toHelmRelease } from "./to-helm-release";

import type { HelmRelease } from "../../../common/k8s-api/endpoints/helm-releases.api";
import type { IAsyncComputed } from "../../../common/utils/async-computed";
import type { HelmReleaseObject } from "./release-objects/helm-release-object-api";

// When more releases than this have changed, all of them are read again, rather than each one by its name.
const maxReadsByName = 10;

// Where a release is stored, which is not always the namespace it is in.
const getStorageId = (release: HelmRelease) => `${release.storageNamespace ?? release.getNs()}/${release.getName()}`;

/**
 * The storage ids of the releases that were read from another version of their release object than the current one,
 * that have no release object any more, or that are not in `releases` yet.
 */
const getOutdatedIds = (releases: HelmRelease[], objects: HelmReleaseObject[]) => {
  const latest = new Map<string, { revision: number; resourceVersion: string }>();

  for (const object of objects) {
    const { name, status, version } = object.metadata.labels ?? {};
    const id = `${object.getNs()}/${name}`;
    const revision = Number(version);

    if (name && status !== "superseded" && revision > (latest.get(id)?.revision ?? -1)) {
      latest.set(id, { revision, resourceVersion: object.getResourceVersion() });
    }
  }

  const listed = new Map(releases.map((release) => [getStorageId(release), release]));

  return new Set(
    [...listed.keys(), ...latest.keys()].filter(
      (id) => listed.get(id)?.resourceVersion !== latest.get(id)?.resourceVersion,
    ),
  );
};

/**
 * The latest revision of each release: one whose release object was copied to another namespace is stored twice.
 */
const getLatestRevisions = (releases: HelmRelease[]) => {
  const latest = new Map<string, HelmRelease>();

  for (const release of releases) {
    const other = latest.get(release.getId());

    if (!other || release.getRevision() > other.getRevision()) {
      latest.set(release.getId(), release);
    }
  }

  return [...latest.values()];
};

const releasesInjectable = getInjectable({
  id: "releases",

  instantiate: (di): IAsyncComputed<HelmRelease[]> => {
    const clusterContext = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
    const hostedClusterId = di.inject(hostedClusterIdInjectable);
    const releaseObjects = di.inject(releaseObjectsInjectable);
    const requestListHelmReleases = di.inject(requestListHelmReleasesInjectable);
    const logger = di.inject(prefixedLoggerInjectable, "HELM-RELEASES");

    assert(hostedClusterId, "hostedClusterId is required");

    const read = async (namespace?: string, name?: string) => {
      const result = await requestListHelmReleases({ clusterId: hostedClusterId, namespace, name });

      if (result.callWasSuccessful) {
        return result.response.map(toHelmRelease);
      }

      logger.warn("Failed to list helm releases", { error: result.error });

      return [];
    };

    // The last read of each selected namespace, or of all of them under `undefined`. The changes that come while a read
    // is running wait for it, and then the last of them reads what that read has not seen.
    let reads = new Map<string | undefined, Promise<HelmRelease[]>>();
    let lastChange = 0;
    const invalidated = new Set<string | undefined>();

    const update = async (releases: HelmRelease[], namespace?: string) => {
      if (invalidated.delete(namespace)) {
        return read(namespace);
      }

      const objects = releaseObjects.get();

      if (!objects) {
        return releases;
      }

      const outdatedIds = getOutdatedIds(
        releases,
        objects.filter((object) => !namespace || object.getNs() === namespace),
      );

      if (outdatedIds.size === 0) {
        return releases;
      }

      if (outdatedIds.size > maxReadsByName) {
        return read(namespace);
      }

      const updated = await Promise.all([...outdatedIds].map((id) => read(...(id.split("/") as [string, string]))));

      return sortBy(
        [...releases.filter((release) => !outdatedIds.has(getStorageId(release))), ...updated.flat()],
        ["name", "namespace", "storageNamespace"],
      );
    };

    const releases = asyncComputed({
      getValueFromObservedPromise: async () => {
        void releaseObjects.get();

        const change = ++lastChange;
        const namespaces = clusterContext.hasSelectedAll ? [undefined] : clusterContext.contextNamespaces;

        reads = new Map(
          namespaces.map((namespace) => [
            namespace,
            reads.get(namespace)?.then(
              (releases) => (change === lastChange ? update(releases, namespace) : releases),
              () => read(namespace),
            ) ?? read(namespace),
          ]),
        );

        return getLatestRevisions((await Promise.all(reads.values())).flat());
      },
      valueWhenPending: [],
      betweenUpdates: "show-latest-value",
    });

    return {
      ...releases,

      // Reads all releases again, also when the release objects have not changed yet.
      invalidate: () => {
        for (const namespace of reads.keys()) {
          invalidated.add(namespace);
        }

        releases.invalidate();
      },
    };
  },
});

export default releasesInjectable;
