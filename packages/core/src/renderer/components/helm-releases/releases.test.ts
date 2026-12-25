/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { flushPromises } from "@freelensapp/test-utils";
import { observable, reaction, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import requestListHelmReleasesInjectable from "../../../features/helm-releases/renderer/request-list-helm-releases.injectable";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterIdInjectable from "../../cluster-frame-context/hosted-cluster-id.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { HelmReleaseObject } from "./release-objects/helm-release-object-api";
import releaseObjectsInjectable from "./release-objects/release-objects.injectable";
import releasesInjectable from "./releases.injectable";

import type { IObservableValue } from "mobx";

import type { HelmRelease } from "../../../common/k8s-api/endpoints/helm-releases.api";
import type { IAsyncComputed } from "../../../common/utils/async-computed";

interface Revision {
  namespace: string;
  name: string;
  version: number;
  status: string;
  resourceVersion: string;
  storageNamespace: string;
}

let changes = 0;

/** A revision of a release as it is after a change in the cluster. */
const revision = (
  namespace: string,
  name: string,
  version: number,
  status = "deployed",
  storageNamespace = namespace,
): Revision => ({
  namespace,
  name,
  version,
  status,
  resourceVersion: String(++changes),
  storageNamespace,
});

const toReleaseObject = ({ storageNamespace: namespace, name, version, status, resourceVersion }: Revision) =>
  new HelmReleaseObject({
    kind: "PartialObjectMetadata",
    apiVersion: "meta.k8s.io/v1",
    metadata: {
      name: `sh.helm.release.v1.${name}.v${version}`,
      namespace,
      uid: `${namespace}/${name}/${version}`,
      resourceVersion,
      selfLink: `/api/v1/namespaces/${namespace}/secrets/sh.helm.release.v1.${name}.v${version}`,
      labels: { owner: "helm", name, status, version: String(version) },
    },
  });

/** As main does, keeps the latest revision of each release, and the first one of two that are equal. */
const isLatest = (release: Revision, index: number, all: Revision[]) =>
  !all.some(
    (other, otherIndex) =>
      other.namespace === release.namespace &&
      other.name === release.name &&
      (other.version > release.version || (other.version === release.version && otherIndex < index)),
  );

describe("the list of Helm releases", () => {
  let stored: Revision[];
  let releaseObjects: IObservableValue<HelmReleaseObject[] | undefined>;
  let clusterContext: { contextNamespaces: string[]; hasSelectedAll: boolean };
  let reads: string[];
  let answers: (() => void)[];
  let releases: IAsyncComputed<HelmRelease[]>;
  let stopObserving: () => void;

  /** Lets the metadata of the release objects, as they are now, arrive in the renderer. */
  const receiveReleaseObjects = async () => {
    runInAction(() => releaseObjects.set(stored.map(toReleaseObject)));
    await flushPromises();
  };

  /** Answers the reads under way, and the ones that follow them, with the releases as they are now. */
  const answerReads = async () => {
    while (answers.length > 0) {
      for (const answer of answers.splice(0)) {
        answer();
      }

      await flushPromises();
    }
  };

  const shown = () => releases.value.get().map((release) => `${release.getId()} ${release.revision} ${release.status}`);

  beforeEach(() => {
    const di = getDiForUnitTesting();

    stored = [
      revision("ns-1", "a", 1, "superseded"),
      revision("ns-1", "a", 2),
      revision("ns-2", "b", 1),
      revision("ns-2", "d", 1, "failed"),
    ];
    releaseObjects = observable.box<HelmReleaseObject[] | undefined>(undefined, { deep: false });
    clusterContext = observable({ contextNamespaces: ["ns-1", "ns-2"], hasSelectedAll: true });
    reads = [];
    answers = [];

    di.override(hostedClusterIdInjectable, () => "some-cluster-id");
    di.override(releaseObjectsInjectable, () => releaseObjects as never);
    di.override(clusterFrameContextForNamespacedResourcesInjectable, () => clusterContext as never);
    di.override(requestListHelmReleasesInjectable, () => ({ namespace, name }) => {
      reads.push(`${namespace ?? "*"}/${name ?? "*"}`);

      return new Promise((resolve) => {
        answers.push(() =>
          resolve({
            callWasSuccessful: true,
            response: stored
              .filter((release) => release.status !== "superseded")
              .filter((release) => !namespace || release.storageNamespace === namespace)
              .filter((release) => !name || release.name === name)
              .filter(isLatest)
              .sort((left, right) => (left.name < right.name ? -1 : 1))
              .map(({ version, ...release }) => ({
                ...release,
                revision: String(version),
                chart: "chart-1.0.0",
                app_version: "1.0.0",
                updated: "2026-01-01T00:00:00Z",
              })),
          }),
        );
      });
    });

    releases = di.inject(releasesInjectable);
    stopObserving = reaction(
      () => releases.value.get(),
      () => {},
    );
  });

  afterEach(() => {
    stopObserving();
  });

  it("reads the releases once when the release objects arrive during the read", async () => {
    await receiveReleaseObjects();
    await answerReads();

    expect(reads).toEqual(["*/*"]);
    expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 1 deployed", "ns-2/d 1 failed"]);
    expect(releases.pending.get()).toBe(false);
  });

  it("reads the releases once when the release objects arrive after the read", async () => {
    await answerReads();
    await receiveReleaseObjects();
    await answerReads();

    expect(reads).toEqual(["*/*"]);
  });

  it("reads a release that changed between the read and the list of the release objects", async () => {
    await answerReads();
    stored.push(revision("ns-1", "a", 3));
    await receiveReleaseObjects();
    await answerReads();

    expect(reads).toEqual(["*/*", "ns-1/a"]);
    expect(shown()).toEqual(["ns-1/a 3 deployed", "ns-2/b 1 deployed", "ns-2/d 1 failed"]);
  });

  describe("when the releases and their objects have been read", () => {
    beforeEach(async () => {
      await receiveReleaseObjects();
      await answerReads();
      reads.length = 0;
    });

    it("reads only the release that is upgraded", async () => {
      stored.push(revision("ns-2", "b", 2, "pending-upgrade"));
      await receiveReleaseObjects();
      await answerReads();

      expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 2 pending-upgrade", "ns-2/d 1 failed"]);

      stored = [
        ...stored.filter((release) => release.name !== "b"),
        revision("ns-2", "b", 1, "superseded"),
        revision("ns-2", "b", 2),
      ];
      await receiveReleaseObjects();
      await answerReads();

      expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 2 deployed", "ns-2/d 1 failed"]);
      expect(reads).toEqual(["ns-2/b", "ns-2/b"]);
    });

    it("shows an installed release in the order of the names", async () => {
      stored.push(revision("ns-1", "c", 1));
      await receiveReleaseObjects();
      await answerReads();

      expect(reads).toEqual(["ns-1/c"]);
      expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 1 deployed", "ns-1/c 1 deployed", "ns-2/d 1 failed"]);
    });

    it("no longer shows an uninstalled release", async () => {
      stored = stored.filter((release) => release.name !== "a");
      await receiveReleaseObjects();
      await answerReads();

      expect(reads).toEqual(["ns-1/a"]);
      expect(shown()).toEqual(["ns-2/b 1 deployed", "ns-2/d 1 failed"]);
    });

    it("reads a release that is installed again under the same name and revision", async () => {
      stored = [...stored.filter((release) => release.name !== "b"), revision("ns-2", "b", 1)];
      await receiveReleaseObjects();
      await answerReads();

      expect(reads).toEqual(["ns-2/b"]);
    });

    it("reads nothing when the same release objects are listed again", async () => {
      await receiveReleaseObjects();

      expect(reads).toEqual([]);
      expect(releases.pending.get()).toBe(false);
    });

    describe("when the Secret of a release was copied to another namespace", () => {
      beforeEach(async () => {
        stored.push(revision("ns-1", "a", 2, "deployed", "ns-3"));
        await receiveReleaseObjects();
        await answerReads();
      });

      it("shows the release once", () => {
        expect(reads).toEqual(["ns-3/a"]);
        expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 1 deployed", "ns-2/d 1 failed"]);
      });

      it("does not read the copy again when another release changes", async () => {
        reads.length = 0;
        stored.push(revision("ns-2", "b", 2));
        await receiveReleaseObjects();
        await answerReads();

        expect(reads).toEqual(["ns-2/b"]);
        expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 2 deployed", "ns-2/d 1 failed"]);
      });

      it("shows the latest revision of the two", async () => {
        stored.push(revision("ns-1", "a", 3, "failed"));
        await receiveReleaseObjects();
        await answerReads();

        expect(shown()).toEqual(["ns-1/a 3 failed", "ns-2/b 1 deployed", "ns-2/d 1 failed"]);
      });

      it("still shows the copy when the original is uninstalled", async () => {
        stored = stored.filter((release) => release.storageNamespace !== "ns-1");
        await receiveReleaseObjects();
        await answerReads();

        expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 1 deployed", "ns-2/d 1 failed"]);
      });

      it("shows the release once when both namespaces are selected", async () => {
        runInAction(() =>
          Object.assign(clusterContext, { contextNamespaces: ["ns-1", "ns-3"], hasSelectedAll: false }),
        );
        await flushPromises();
        await answerReads();

        expect(shown()).toEqual(["ns-1/a 2 deployed"]);
      });
    });

    it("reads only the changed release when the releases are stored in another namespace than their own", async () => {
      stored = stored.map((release) => ({ ...release, storageNamespace: "flux-system" }));
      releases.invalidate();
      await receiveReleaseObjects();
      await answerReads();
      reads.length = 0;

      stored.push(revision("ns-2", "b", 2, "deployed", "flux-system"));
      await receiveReleaseObjects();
      await answerReads();

      expect(reads).toEqual(["flux-system/b"]);
      expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 2 deployed", "ns-2/d 1 failed"]);
    });

    it("reads all releases at once when many have changed", async () => {
      for (let index = 0; index < 11; index++) {
        stored.push(revision("ns-3", `many-${index}`, 1));
      }

      await receiveReleaseObjects();
      await answerReads();

      expect(reads).toEqual(["*/*"]);
      expect(shown()).toHaveLength(14);
    });

    it("reads all releases again when invalidated, and starts no read while one is running", async () => {
      releases.invalidate();
      await flushPromises();
      releases.invalidate();
      releases.invalidate();
      await flushPromises();

      expect(reads).toEqual(["*/*"]);

      stored.push(revision("ns-2", "b", 2));
      await answerReads();

      expect(reads).toEqual(["*/*", "*/*"]);
      expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 2 deployed", "ns-2/d 1 failed"]);
    });
  });

  describe("when some namespaces are selected", () => {
    beforeEach(async () => {
      runInAction(() => Object.assign(clusterContext, { contextNamespaces: ["ns-2"], hasSelectedAll: false }));
      await receiveReleaseObjects();
      await answerReads();
      reads.length = 0;
    });

    it("shows the releases of the selected namespaces", () => {
      expect(shown()).toEqual(["ns-2/b 1 deployed", "ns-2/d 1 failed"]);
    });

    it("reads only the namespace that is added", async () => {
      runInAction(() => Object.assign(clusterContext, { contextNamespaces: ["ns-1", "ns-2"] }));
      await flushPromises();
      await answerReads();

      expect(reads).toEqual(["ns-1/*"]);
      expect(shown()).toEqual(["ns-1/a 2 deployed", "ns-2/b 1 deployed", "ns-2/d 1 failed"]);
    });
  });
});
