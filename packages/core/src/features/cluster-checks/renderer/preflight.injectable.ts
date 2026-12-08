/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { apiKubeInjectionToken } from "@freelensapp/kube-api";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import { maxUnpackedReleaseBytes, TooLargeWhenUnpackedError } from "../../../common/utils/inflate-gzip-capped";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import persistentVolumeStoreInjectable from "../../../renderer/components/storage-volumes/store.injectable";
import { getCloudUpgradeInsightsChannel } from "../../cloud/common/state";
import { runChecksSliced } from "../common/all-checks";
import { isLoaded } from "../common/finding";
import { parseDeprecatedApiMetric } from "../common/preflight/api-usage";
import { decodeReleaseManifest, deployedReleases } from "../common/preflight/helm-release";
import { formatMinorVersion, nextMinor, parseMinorVersion } from "../common/preflight/kubernetes-version";
import { listAllPages, maxListedObjects, truncationNote } from "../common/preflight/list-all-pages";
import { preflightChecks } from "../common/preflight/preflight-checks";
import { isPossiblyRemovedApiVersion } from "../common/preflight/removed-apis";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CloudUpgradeInsight } from "../../cloud/common/posture";
import type { CheckRunStats } from "../common/all-checks";
import type { Finding } from "../common/finding";
import type { DeprecatedApiRequest } from "../common/preflight/api-usage";
import type { MinorVersion } from "../common/preflight/kubernetes-version";
import type { ListPage } from "../common/preflight/list-all-pages";
import type { HelmUse, PreflightInputs } from "../common/preflight/preflight-checks";

export type PreflightStatus = "idle" | "running" | "done";

export interface PreflightResult {
  readonly status: PreflightStatus;
  /** What the run is doing, while it runs. */
  readonly step: string;
  /** The version the cluster says it runs, once asked. */
  readonly clusterVersion?: MinorVersion;
  readonly target?: MinorVersion;
  readonly findings: readonly Finding[];
  readonly stats: ReadonlyMap<string, CheckRunStats>;
  /** What could not be read, so that a clean result is not taken for more than it is. */
  readonly notes: readonly string[];
}

export interface Preflight {
  readonly result: { get: () => PreflightResult };
  /** Asks the cluster its version, to suggest the next minor as target. */
  readonly detectClusterVersion: () => Promise<MinorVersion | undefined>;
  readonly run: (target: MinorVersion) => Promise<void>;
  readonly cancel: () => void;
}

const requestTimeoutMs = 20_000;
const listLimit = 500;

const idle: PreflightResult = { status: "idle", step: "", findings: [], stats: new Map(), notes: [] };

const asObject = (kind: string, apiVersion: string, resource: string, item: any): KubeObject =>
  ({
    ...item,
    kind,
    apiVersion,
    selfLink: `/apis/${apiVersion}/${resource}/${item.metadata.name}`,
  }) as KubeObject;

const preflightInjectable = getInjectable({
  id: "cluster-preflight",
  instantiate: (di): Preflight => {
    const apiKube = di.inject(apiKubeInjectionToken);
    const checks = di.inject(clusterCheckFindingsInjectable);
    const volumes = di.inject(persistentVolumeStoreInjectable);
    const clusterId = di.inject(hostedClusterIdInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const result = observable.box<PreflightResult>(idle, { deep: false });
    let controller: AbortController | undefined;

    const set = (change: Partial<PreflightResult>) => runInAction(() => result.set({ ...result.get(), ...change }));

    const read = async (path: string, signal: AbortSignal) => {
      const response = await apiKube.getResponse(path, undefined, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
      });

      if (!response.ok) {
        await response.text().catch(() => {});

        throw new Error(`${response.status}`);
      }

      return response;
    };

    /** Every object of a kind up to the bound, with a note when more were there. */
    const listAll = async (path: string, signal: AbortSignal, what: string, notes: string[]): Promise<any[]> => {
      const { items, truncated } = await listAllPages(async (token) => {
        const response = await read(
          `${path}?limit=${listLimit}${token ? `&continue=${encodeURIComponent(token)}` : ""}`,
          signal,
        );

        return (await response.json()) as ListPage;
      });

      if (truncated) notes.push(truncationNote(what, items.length));

      return items;
    };

    const detectClusterVersion = async () => {
      try {
        const response = await read("/version", new AbortController().signal);
        const version = parseMinorVersion(((await response.json()) as { gitVersion?: string }).gitVersion);

        set({ clusterVersion: version });

        return version;
      } catch {
        return undefined;
      }
    };

    /** Helm releases one at a time: each is decoded, reduced to the objects an old API could be in, and dropped. */
    const helmUsesOf = async (inputs: PreflightInputs, signal: AbortSignal, notes: string[]): Promise<HelmUse[]> => {
      if (!isLoaded(inputs, "secrets") && !isLoaded(inputs, "configMaps")) {
        notes.push("Helm releases were not checked: Secrets and ConfigMaps could not be listed.");

        return [];
      }

      const releases = deployedReleases([...inputs.secrets, ...inputs.configMaps]);
      const uses: HelmUse[] = [];
      let failed = 0;
      let tooLarge = 0;

      for (const [index, { holder, release, revision }] of releases.entries()) {
        if (signal.aborted) break;

        set({ step: `Reading Helm release ${index + 1} of ${releases.length}` });

        try {
          for (const object of await decodeReleaseManifest(holder, signal)) {
            if (isPossiblyRemovedApiVersion(object.apiVersion)) {
              uses.push({ holder, release, revision, object });
            }
          }
        } catch (error) {
          if (signal.aborted) break;

          if (error instanceof TooLargeWhenUnpackedError) tooLarge++;
          else failed++;
        }

        // A release is a few hundred kilobytes: give the window a turn between them.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (tooLarge) {
        notes.push(
          `${tooLarge} Helm releases were not read: too large when unpacked (over ${maxUnpackedReleaseBytes / 1024 / 1024} MiB).`,
        );
      }

      if (failed) notes.push(`${failed} Helm releases could not be decoded.`);

      return uses;
    };

    /** The platform's own upgrade findings, when the cluster is a cloud one and cloud calls are on. */
    const cloudInsightsOf = async (target: MinorVersion, notes: string[]): Promise<CloudUpgradeInsight[]> => {
      if (!clusterId) {
        return [];
      }

      set({ step: "Reading the cloud platform's upgrade insights" });

      try {
        const answer = await requestFromChannel(getCloudUpgradeInsightsChannel, {
          clusterId,
          targetVersion: formatMinorVersion(target),
        });

        if (answer.state === "unavailable") {
          notes.push(`The cloud platform's upgrade insights were not read: ${answer.unavailable.message}`);

          return [];
        }

        if (answer.state === "ready") {
          notes.push(...answer.notes);

          return [...answer.insights];
        }
      } catch (error) {
        notes.push(`The cloud platform's upgrade insights were not read: ${String(error)}`);
      }

      return [];
    };

    return {
      result: { get: () => result.get() },
      detectClusterVersion,
      cancel: () => controller?.abort(),
      run: async (target) => {
        controller?.abort();

        const own = new AbortController();
        const { signal } = own;
        const notes: string[] = [];

        controller = own;
        set({ ...idle, status: "running", step: "Starting", target, clusterVersion: result.get().clusterVersion });

        try {
          const clusterVersion = result.get().clusterVersion ?? (await detectClusterVersion());

          set({ step: "Reading the API server's record of deprecated API requests" });

          let deprecatedApiRequests: DeprecatedApiRequest[] | undefined;

          try {
            deprecatedApiRequests = parseDeprecatedApiMetric(await (await read("/metrics", signal)).text());
          } catch {
            notes.push(
              "The API server's metrics are not readable with this account: requests to deprecated APIs were not checked.",
            );
          }

          set({ step: "Listing APIServices and volumes" });

          const apiServices = await listAll("/apis/apiregistration.k8s.io/v1/apiservices", signal, "APIServices", notes)
            .then((items) =>
              items.map((item) => asObject("APIService", "apiregistration.k8s.io/v1", "apiservices", item)),
            )
            .catch(() => {
              notes.push("APIServices could not be listed.");

              return [];
            });
          const podSecurityPolicies = await listAll(
            "/apis/policy/v1beta1/podsecuritypolicies",
            signal,
            "PodSecurityPolicies",
            notes,
          )
            .then((items) =>
              items.map((item) => asObject("PodSecurityPolicy", "policy/v1beta1", "podsecuritypolicies", item)),
            )
            .catch(() => []);
          const persistentVolumes = await volumes
            .loadAll()
            .then(() => {
              if (volumes.items.length > maxListedObjects)
                notes.push(truncationNote("PersistentVolumes", maxListedObjects));

              return volumes.items.slice(0, maxListedObjects);
            })
            .catch(() => {
              notes.push("PersistentVolumes could not be listed.");

              return [];
            });

          if (signal.aborted) {
            return;
          }

          const base = checks.inputs();
          const inputs: PreflightInputs = {
            ...base,
            target,
            clusterVersion,
            helmUses: [],
            deprecatedApiRequests,
            apiServices,
            persistentVolumes,
            podSecurityPolicies,
          };

          const helmUses = await helmUsesOf(inputs, signal, notes);
          const cloudInsights = await cloudInsightsOf(target, notes);

          if (signal.aborted) {
            return;
          }

          set({ step: "Running the checks" });

          const { findings, stats } = await runChecksSliced({ ...inputs, helmUses, cloudInsights }, preflightChecks);

          if (!signal.aborted) {
            set({ status: "done", step: "", findings, stats, notes });
          }
        } catch (error) {
          if (!signal.aborted) {
            set({ status: "done", step: "", notes: [...notes, `The preflight failed: ${String(error)}`] });
          }
        } finally {
          if (signal.aborted && controller === own) {
            set({ status: "idle", step: "" });
          }
        }
      },
    };
  },
});

export const suggestedTarget = (clusterVersion: MinorVersion | undefined): string =>
  clusterVersion ? formatMinorVersion(nextMinor(clusterVersion)) : "";

export default preflightInjectable;
