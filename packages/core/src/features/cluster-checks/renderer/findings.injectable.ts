/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed, observable, reaction, runInAction } from "mobx";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import { isFullyLoaded } from "../../../common/k8s-api/is-fully-loaded";
import { formatKubeApiResource } from "../../../common/rbac";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import subscribeStoresInjectable from "../../../renderer/kube-watch-api/subscribe-stores.injectable";
import cloudPostureInjectable from "../../cloud/renderer/cloud-posture.injectable";
import gpuSignalsInjectable from "../../gpus/renderer/gpu-signals.injectable";
import loadBalancerEnvironmentInjectable from "../../load-balancers/renderer/load-balancer-environment.injectable";
import loadBalancerSweepInjectable from "../../load-balancers/renderer/load-balancer-sweep.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { builtinChecks, runChecksDetailed, runChecksSliced } from "../common/all-checks";
import { CheckReuse } from "../common/check-reuse";
import { sweepItemsOf } from "../common/checks/load-balancers";
import { CheckGovernor } from "../common/custom/check-governor";
import { groupOf } from "../common/custom/custom-check";
import { defaultClusterChecksPreferences } from "../common/preferences";
import checkResultsInjectable from "./check-results.injectable";
import checkStoresInjectable, { pageOnlyLists } from "./check-stores.injectable";
import customChecksInjectable from "./custom-checks.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { IComputedValue } from "mobx";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { CheckRunStats } from "../common/all-checks";
import type { ResourceRef } from "../common/custom/custom-check";
import type { CheckDefinition, CheckInputs, Finding, ListName } from "../common/finding";

/**
 * How often, at most, the checks run again while objects change: every second for the Checks page,
 * every thirty in the background, where on a busy cluster they would otherwise run without a pause.
 */
const pageIntervalMs = 1_000;
const backgroundIntervalMs = 30_000;
/** A check that takes longer than this in a run is logged once, to find what costs a frame. */
const slowCheckMs = 200;
/** How often, at least, for the checks that depend on time. */
const clockTickMs = 60_000;

/**
 * How long to wait before the next run: the interval after the last one, and never less than three
 * times what that took, so that a run that is slow on a large cluster leaves the window most of its time.
 */
export const nextRunDelay = ({
  interval,
  lastRun,
  lastDuration,
  now,
}: {
  interval: number;
  lastRun: number;
  lastDuration: number;
  now: number;
}) => Math.max(0, lastRun + Math.max(interval, 3 * lastDuration) - now);

/** Who wants the checks to run: the Checks page loads every list, the background all but the large ones. */
export type CheckRunner = "page" | "background";

export interface ClusterCheckFindings {
  readonly findings: IComputedValue<readonly Finding[]>;
  /** The findings of each object, by its uid. */
  readonly findingsByUid: IComputedValue<ReadonlyMap<string, readonly Finding[]>>;
  readonly stats: IComputedValue<ReadonlyMap<string, CheckRunStats>>;
  /** Every check, built in or the user's, turned off or not. */
  readonly checks: IComputedValue<readonly CheckDefinition[]>;
  readonly checkById: IComputedValue<ReadonlyMap<string, CheckDefinition>>;
  /** While the lists are read namespace by namespace, how many of those lists are done, over all the stores */
  readonly namespaceReads: IComputedValue<{ done: number; total: number } | undefined>;
  /** Whether the checks have run over every list they read, once loaded. */
  readonly isLoaded: IComputedValue<boolean>;
  /** Whether the checks run now, for the page or in the background. */
  readonly isRunning: IComputedValue<boolean>;
  /**
   * Runs the checks until the returned function is called. The page loads Secrets and
   * ConfigMaps too; the background does not, and the checks that need them find nothing then.
   */
  readonly run: (runner: CheckRunner) => () => void;
  /** What the stores hold now, as the checks read it. */
  readonly inputs: () => CheckInputs;
  /** Runs these checks once over what is loaded now, for a check being written. */
  readonly tryChecks: (checks: readonly CheckDefinition[]) => ReturnType<typeof runChecksDetailed>;
  /** The store of a kind; undefined for a kind the cluster does not serve. */
  readonly storeOf: (ref: ResourceRef) => KubeObjectStore<KubeObject, any, any> | undefined;
  /** Loads these kinds too, for a check being written, until the returned function is called. */
  readonly watchReads: (refs: readonly ResourceRef[]) => () => void;
}

/** What the views show of a run: its findings and how many objects each check could not evaluate. */
const signatureOf = ({ findings, stats }: ReturnType<typeof runChecksDetailed>) =>
  [
    ...findings.map((finding) => `${finding.checkId} ${finding.uid} ${finding.severity} ${finding.message}`),
    ...[...stats].map(([id, { errorCount, stopped }]) => `${id} ${errorCount} ${stopped ?? ""}`),
  ].join("\n");

const refKey = (ref: ResourceRef) => `${ref.apiVersion ? groupOf(ref.apiVersion) : "*"}/${ref.kind}`;

/**
 * The findings of every check over what the stores hold, every namespace of them. While they run,
 * they run again at most once a second while objects change, so that a busy cluster's watch events
 * do not run them for every event, and once a minute without a change, for the checks of how long
 * something lasted.
 */
const clusterCheckFindingsInjectable = getInjectable({
  id: "cluster-check-findings",
  instantiate: (di): ClusterCheckFindings => {
    const stores = di.inject(checkStoresInjectable);
    const custom = di.inject(customChecksInjectable);
    const apiManager = di.inject(apiManagerInjectable);
    const subscribeStores = di.inject(subscribeStoresInjectable);
    const clusterContext = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
    const preferences = di.inject(userPreferencesStateInjectable);
    const cluster = di.inject(hostedClusterInjectable);
    const { results, visible, findingsByUid } = di.inject(checkResultsInjectable);
    const cloudPosture = di.inject(cloudPostureInjectable);
    const gpuSignals = di.inject(gpuSignalsInjectable);
    const lbEnvironment = di.inject(loadBalancerEnvironmentInjectable);
    const lbSweep = di.inject(loadBalancerSweepInjectable);
    const runners = observable.map<CheckRunner, number>();
    const clock = observable.box(Date.now());
    let hasRun = false;

    const disabled = computed(() => new Set((preferences.clusterChecks ?? defaultClusterChecksPreferences).disabled));
    const checks = computed(() => [...builtinChecks, ...custom.definitions.get()]);
    const enabledChecks = computed(() => checks.get().filter((check) => !disabled.get().has(check.id)));
    const withPage = computed(() => (runners.get("page") ?? 0) > 0);
    const extraReads = observable.map<string, { ref: ResourceRef; count: number }>({}, { deep: false });
    const lists = computed(() =>
      (Object.keys(stores) as ListName[]).filter((list) => withPage.get() || !pageOnlyLists.has(list)),
    );

    /** The store of a kind a check of the user names; undefined for a kind the cluster does not serve. */
    const storeOf = (ref: ResourceRef): KubeObjectStore<KubeObject, any, any> | undefined => {
      const group = ref.apiVersion === undefined ? undefined : groupOf(ref.apiVersion);
      const api = apiManager.getApi(
        (each) => each.kind === ref.kind && (group === undefined || groupOf(each.apiVersionWithGroup) === group),
      );

      return api ? (apiManager.getStore(api) as KubeObjectStore<KubeObject, any, any> | undefined) : undefined;
    };
    // A check of the user on Secrets or ConfigMaps runs only while the page is open, as the built-in ones do.
    const pageOnlyStores = new Set<unknown>([...pageOnlyLists].map((list) => stores[list]));
    const customStores = computed(() => {
      const byRef = new Map<string, KubeObjectStore<KubeObject, any, any>>();

      for (const check of enabledChecks.get()) {
        for (const ref of check.reads ?? []) {
          const store = storeOf(ref);

          if (store && (withPage.get() || !(check.pageOnly || pageOnlyStores.has(store)))) {
            byRef.set(refKey(ref), store);
          }
        }
      }

      // The kinds of a check being written load whatever they are: the user asked for them.
      for (const { ref } of extraReads.values()) {
        const store = storeOf(ref);

        if (store) {
          byRef.set(refKey(ref), store);
        }
      }

      return byRef;
    });
    // A kind the user may not list is not subscribed: its list would only be refused, in every namespace.
    const isShown = (store: KubeObjectStore<KubeObject, any, any>) =>
      cluster === undefined ||
      cluster.resourcesToShow.has(formatKubeApiResource({ group: store.api.apiGroup, apiName: store.api.apiResource }));
    const wantedStores = computed(() =>
      [...new Set([...lists.get().map((list) => stores[list]), ...customStores.get().values()])].filter(isShown),
    );

    const inputsNow = (): CheckInputs => {
      const inputs = Object.fromEntries(
        (Object.keys(stores) as ListName[]).map((list) => [
          list,
          lists.get().includes(list) ? stores[list].items.slice() : [],
        ]),
      ) as unknown as Omit<
        CheckInputs,
        "now" | "objectsOf" | "loaded" | "cloudPosture" | "gpuSignals" | "loadBalancers"
      >;
      const loaded = new Set(lists.get().filter((list) => isFullyLoaded(stores[list]) && !stores[list].failedLoading));
      const customItems = new Map([...customStores.get()].map(([key, store]) => [key, store.items.slice()]));

      return {
        ...inputs,
        loaded,
        objectsOf: (ref) => customItems.get(refKey(ref)) ?? [],
        cloudPosture: cloudPosture.report(),
        gpuSignals: gpuSignals.report(),
        loadBalancers: {
          served: lbEnvironment.served,
          ...(lbSweep.cloud() ? { cloud: lbSweep.cloud() } : {}),
          ...(lbSweep.report() ? { sweep: lbSweep.report() } : {}),
        },
        now: clock.get(),
      };
    };
    const runOnce = (checksToRun: readonly CheckDefinition[]) => runChecksDetailed(inputsNow(), checksToRun);

    /** Keeps every wanted store subscribed in every namespace while the checks run. */
    const subscribe = () => {
      const subscriptions = new Map<KubeObjectStore<KubeObject, any, any>, () => void>();
      const sync = () => {
        const wanted = new Set(wantedStores.get());
        // With every namespace selected, the lists open in the window already watch every
        // namespace: share their watches rather than watch everything twice. Otherwise the
        // store follows the cluster's namespaces itself, listing only those that appear.
        const followAllNamespaces = !clusterContext.hasSelectedAll;

        for (const [store, dispose] of subscriptions) {
          if (!wanted.has(store)) {
            dispose();
            subscriptions.delete(store);
          }
        }

        for (const store of wanted) {
          if (!subscriptions.has(store)) {
            // A list the user may not read fails to load, and the checks that need it find nothing in it.
            subscriptions.set(
              store,
              subscribeStores([store], { followAllNamespaces, onLoadFailure: () => {}, background: true }),
            );
          }
        }
      };
      // The new subscriptions are made before the old ones go, so that no store is left without a
      // subscriber in between: one would let its items go and load them all again.
      const resubscribeAll = () => {
        const previous = [...subscriptions.values()];

        subscriptions.clear();
        sync();
        for (const dispose of previous) dispose();
      };
      const stopFollowingStores = reaction(() => wantedStores.get(), sync, { fireImmediately: true });
      // Only a switch between the selection and every namespace changes what is shared: a namespace
      // that comes or goes is followed by the watch of each store itself
      const stopFollowingNamespaces = reaction(() => clusterContext.hasSelectedAll, resubscribeAll);

      return () => {
        stopFollowingStores();
        stopFollowingNamespaces();
        for (const dispose of subscriptions.values()) dispose();
        subscriptions.clear();
      };
    };

    const governor = new CheckGovernor();
    const loggedSlow = new Set<string>();

    const start = () => {
      const timer = setInterval(() => clock.set(Date.now()), clockTickMs);
      const unsubscribe = subscribe();
      const stopWatchingPosture = cloudPosture.watch();
      const stopWatchingGpus = gpuSignals.watch();
      const reuse = new CheckReuse();
      let stopped = false;
      let inProgress = false;
      let changedDuringRun = false;
      let pending: ReturnType<typeof setTimeout> | undefined;
      let lastRun = 0;
      let lastDuration = 0;
      let lastSignature = "";
      let loadedOnce = false;

      // One run at a time, sliced so that it never freezes the window, and no sooner than the
      // interval after the last one; a change during a run is taken by the next.
      const schedule = () => {
        if (stopped || pending) {
          return;
        }

        if (inProgress) {
          changedDuringRun = true;

          return;
        }

        // Quickly until every list has loaded once, so that the first findings come as the lists do;
        // a list that loads again later, when the namespaces change say, does not make it quick again.
        loadedOnce ||= wantedStores.get().every((store) => isFullyLoaded(store) || store.failedLoading);

        const interval = withPage.get() || !loadedOnce ? pageIntervalMs : backgroundIntervalMs;

        pending = setTimeout(() => void run(), nextRunDelay({ interval, lastRun, lastDuration, now: Date.now() }));
      };
      const run = async () => {
        pending = undefined;
        inProgress = true;
        lastRun = Date.now();
        const startedAt = performance.now();

        try {
          const inputs = inputsNow();
          const result = await runChecksSliced(inputs, enabledChecks.get(), undefined, governor, reuse);

          if (!stopped) lbSweep.plan(() => sweepItemsOf(inputs));

          for (const [id, { ms }] of result.stats) {
            if (ms > slowCheckMs && !loggedSlow.has(id)) {
              loggedSlow.add(id);
              console.warn(`[cluster-checks] the check ${id} took ${Math.round(ms)} ms in one run`);
            }
          }

          if (!stopped) {
            hasRun = true;
            const signature = signatureOf(result);

            // A run that found what the last one did changes nothing for the views: they are not
            // told, so the sidebar, the lists and the details do not render again for nothing.
            if (signature !== lastSignature || !results.get().running) {
              lastSignature = signature;
              runInAction(() => results.set({ ...result, running: true }));
            }
          }
        } catch (error) {
          console.error("[cluster-checks] a run of the checks failed", error);
        } finally {
          lastDuration = performance.now() - startedAt;
          inProgress = false;

          if (changedDuringRun) {
            changedDuringRun = false;
            schedule();
          }
        }
      };
      const stopFollowing = reaction(
        () => {
          clock.get();
          enabledChecks.get();
          cloudPosture.report();
          gpuSignals.report();
          lbSweep.report();
          // Reading the length subscribes to every change of an observable array, as a copy would,
          // without copying ten thousand pods on every watch event of a busy cluster.
          lists.get().forEach((list) => stores[list].items.length);
          [...customStores.get().values()].forEach((store) => store.items.length);

          return {};
        },
        schedule,
        { fireImmediately: true },
      );

      return () => {
        stopped = true;
        clearTimeout(pending);
        clearInterval(timer);
        stopFollowing();
        unsubscribe();
        stopWatchingPosture();
        stopWatchingGpus();
        lbSweep.stop();
      };
    };

    let stop: (() => void) | undefined;
    const running = computed(() => [...runners.values()].some((count) => count > 0));

    reaction(
      () => running.get(),
      (isRunning) => {
        if (isRunning && !stop) {
          stop = start();
        } else if (!isRunning && stop) {
          stop();
          stop = undefined;
          hasRun = false;
          runInAction(() => results.set({ findings: [], stats: new Map(), running: false }));
        }
      },
    );

    // What the user has not cleared: the page, the catalog and the AI chat see these.
    const findings = visible;

    return {
      findings,
      findingsByUid,
      stats: computed(() => results.get().stats),
      checks,
      checkById: computed(() => new Map(checks.get().map((check) => [check.id, check]))),
      namespaceReads: computed(() => {
        let done = 0;
        let total = 0;

        for (const store of wantedStores.get()) {
          const reading = store.loadingProgress?.namespaces;

          if (reading) {
            done += reading.done;
            total += reading.total;
          }
        }

        return total > 0 ? { done, total } : undefined;
      }),
      isLoaded: computed(() => {
        results.get();

        return hasRun && wantedStores.get().every((store) => isFullyLoaded(store) || store.failedLoading);
      }),
      isRunning: running,
      run: (runner) => {
        runInAction(() => runners.set(runner, (runners.get(runner) ?? 0) + 1));

        return () => runInAction(() => runners.set(runner, Math.max(0, (runners.get(runner) ?? 1) - 1)));
      },
      inputs: inputsNow,
      tryChecks: (checksToRun) => runOnce(checksToRun),
      storeOf,
      watchReads: (refs) => {
        runInAction(() => {
          for (const ref of refs) {
            const key = refKey(ref);

            extraReads.set(key, { ref, count: (extraReads.get(key)?.count ?? 0) + 1 });
          }
        });

        return () =>
          runInAction(() => {
            for (const ref of refs) {
              const key = refKey(ref);
              const count = (extraReads.get(key)?.count ?? 1) - 1;

              if (count > 0) {
                extraReads.set(key, { ref, count });
              } else {
                extraReads.delete(key);
              }
            }
          });
      },
    };
  },
});

export default clusterCheckFindingsInjectable;
