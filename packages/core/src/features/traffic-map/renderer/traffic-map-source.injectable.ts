/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { compareShallow, computed, observable, reaction, runInAction, when } from "mobx";
import { apiBaseServerAddressInjectionToken } from "../../../common/k8s-api/api-base-configs";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import createKubeJsonApiInjectable from "../../../common/k8s-api/create-kube-json-api.injectable";
import { isFullyLoaded } from "../../../common/k8s-api/is-fully-loaded";
import { apiKubePrefix } from "../../../common/vars";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { inPreferredVersions } from "../../../renderer/components/custom-resources/discovered-custom-resources.injectable";
import namespaceStoreInjectable from "../../../renderer/components/namespaces/store.injectable";
import ingressClassStoreInjectable from "../../../renderer/components/network-ingresses/ingress-class-store.injectable";
import ingressStoreInjectable from "../../../renderer/components/network-ingresses/ingress-store.injectable";
import serviceStoreInjectable from "../../../renderer/components/network-services/store.injectable";
import subscribeStoresInjectable from "../../../renderer/kube-watch-api/subscribe-stores.injectable";
import { objectPath, resolveResource } from "../../ai-chat/renderer/resources";
import { toKubeRequestError } from "../../change-records/renderer/kube-access";
import { gatewayApiGroup, gatewayApiResources, isRouteKind } from "../common/gateway-api";

import type { KubeObject } from "@freelensapp/kube-object";

import type { IComputedValue } from "mobx";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { KubeApiResource } from "../../../common/rbac";
import type { SubscribableStore } from "../../../renderer/kube-watch-api/kube-watch-api";
import type {
  GatewayApiKind,
  GatewayClassObject,
  GatewayObject,
  IngressClassObject,
  IngressObject,
  NamespaceObject,
  ReferenceGrantObject,
  RouteObject,
  ServiceEndpoints,
  ServiceLookup,
  ServiceObject,
  TrafficInputs,
} from "../common/gateway-api";
import type { GraphObjectRef } from "../common/graph-model";

type AnyStore = KubeObjectStore<KubeObject, any, any>;

/** A namespace with at least this many Services to read is listed once rather than read Service by Service. */
const listNamespaceFrom = 5;
const servicesPerList = 1000;
const concurrentReads = 6;
/** The most endpoints the "all endpoints" view reads; the namespaces in view may have more. */
export const maxEndpointsRead = 5000;
/** From this many namespaces to read, one list of the whole cluster replaces the list of each. */
const clusterWideFrom = 10;
const slicesPerPage = 100;

export type EndpointsMode = "off" | "all" | "not-ready";

export interface EndpointsReadStatus {
  readonly reading: boolean;
  /** The endpoints read so far. */
  readonly count: number;
  /** The namespaces in view have more endpoints than were read. */
  readonly truncated: boolean;
  readonly failures: readonly string[];
}

export interface TrafficMapStatus {
  /** The Gateway API kinds the cluster serves, in the versions read. */
  readonly kinds: readonly { kind: GatewayApiKind; version: string }[];
  readonly loading: boolean;
  /** The lists that failed, such as one the user may not read. */
  readonly failures: readonly string[];
}

export interface TrafficMapSource {
  /** Lists and watches what the map shows until the function it returns is called. */
  open(): () => void;
  readonly status: IComputedValue<TrafficMapStatus>;
  /**
   * The objects as they are now. Reading them in a reaction observes the Gateway API and Ingress
   * stores and what was read of Services, not the namespaces, whose labels seldom change.
   */
  inputs(): TrafficInputs;
  /** Changes when a Service has been read or a Service's endpoints have: the inputs changed. */
  readonly lookups: IComputedValue<number>;
  /** Resolves when the lists are loaded, or failed, or after the timeout. */
  whenLoaded(timeoutMs: number): Promise<void>;
  /** Resolves when these Services, by "namespace/name", have been read, or after the timeout. */
  whenServicesRead(keys: readonly string[], timeoutMs: number): Promise<void>;
  selfLinkOf(ref: GraphObjectRef): string | undefined;
  /**
   * Shows the endpoints of every Service of these namespaces, or only the not-ready ones, or none. Each
   * namespace is read once, in turn, until Refresh; a namespace already read is not read again.
   */
  showEndpoints(mode: EndpointsMode, namespaces: readonly string[]): void;
  readonly endpointsStatus: IComputedValue<EndpointsReadStatus>;
  expand(serviceKey: string): void;
  collapse(serviceKey: string): void;
  isExpanded(serviceKey: string): boolean;
  /** Reads the Services and the expanded endpoints again. */
  refresh(): void;
}

interface Dependencies {
  knownResources: () => readonly KubeApiResource[];
  getStore: (apiBase: string) => AnyStore | undefined;
  ingresses: AnyStore;
  ingressClasses: AnyStore;
  services: AnyStore;
  namespaces: AnyStore;
  subscribeStores: (
    stores: SubscribableStore[],
    options: { followAllNamespaces: boolean; onLoadFailure: (error: unknown) => void },
  ) => () => void;
  get: (path: string, query?: Record<string, string | number>) => Promise<unknown>;
}

/** The endpoints of EndpointSlices, once per address, ready ones first. */
const endpointsOfSlices = (slices: Record<string, any>[]): ServiceEndpoints["endpoints"] => {
  const seen = new Map<string, ServiceEndpoints["endpoints"][number]>();

  for (const slice of slices) {
    for (const endpoint of (slice.endpoints ?? []) as Record<string, any>[]) {
      const address = String(endpoint.addresses?.[0] ?? "");

      if (!address || seen.has(address)) continue;

      seen.set(address, {
        name: address,
        // An endpoint whose readiness is not known counts as ready, as the specification asks.
        ready: endpoint.conditions?.ready !== false,
        terminating: endpoint.conditions?.terminating === true,
        ...(endpoint.targetRef?.kind === "Pod" ? { pod: String(endpoint.targetRef.name) } : {}),
        ...(endpoint.nodeName ? { node: String(endpoint.nodeName) } : {}),
      });
    }
  }

  return [...seen.values()].sort(
    (left, right) => Number(right.ready) - Number(left.ready) || left.name.localeCompare(right.name),
  );
};

const asList = (value: unknown) => ((value as { items?: unknown[] } | undefined)?.items ?? []) as Record<string, any>[];

export class TrafficMapSourceImpl implements TrafficMapSource {
  private users = 0;
  private stopWatching?: () => void;
  private readonly failures = observable.array<string>([], { deep: false });
  private readonly serviceLookups = observable.map<string, ServiceLookup>({}, { deep: false });
  private readonly endpointsOf = observable.map<string, ServiceEndpoints>({}, { deep: false });
  private readonly expanded = observable.set<string>();
  private readonly bulkMode = observable.box<EndpointsMode>("off");
  private readonly bulkEndpoints = observable.map<string, ServiceEndpoints>({}, { deep: false });
  private readonly bulkNamespaces = observable.set<string>();
  private readonly bulkStatus = observable.box<{ reading: boolean; count: number; truncated: boolean }>(
    { reading: false, count: 0, truncated: false },
    { deep: false },
  );
  private readonly bulkFailures = observable.array<string>([], { deep: false });
  private wanted: readonly string[] = [];
  private attempted = new Set<string>();
  private bulkGeneration = 0;
  private readonly lookupVersion = observable.box(0);
  private readonly pending = new Set<string>();
  private reading = false;
  private endpointQueue: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(private readonly dependencies: Dependencies) {}

  /** The Gateway API kinds the cluster serves, in the version it prefers, with their stores. */
  private readonly gatewayResources = computed(
    () => {
      const served = inPreferredVersions(
        this.dependencies
          .knownResources()
          .filter((resource) => resource.group === gatewayApiGroup && !resource.apiName.includes("/")),
      );

      return gatewayApiResources.flatMap(({ kind, plural }) => {
        const resource = served.find(({ apiName }) => apiName === plural);
        const apiBase = resource && `/apis/${gatewayApiGroup}/${resource.version}/${plural}`;
        const store = apiBase ? this.dependencies.getStore(apiBase) : undefined;

        return resource && store ? [{ kind, version: resource.version, store }] : [];
      });
    },
    {
      equals: (left, right) =>
        left.length === right.length &&
        left.every(
          (resource, index) => resource.store === right[index].store && resource.version === right[index].version,
        ),
    },
  );

  private readonly stores = computed(
    () => [
      ...this.gatewayResources.get().map(({ store }) => store),
      this.dependencies.ingresses,
      this.dependencies.ingressClasses,
    ],
    { equals: compareShallow },
  );

  readonly status = computed(
    (): TrafficMapStatus => ({
      kinds: this.gatewayResources.get().map(({ kind, version }) => ({ kind, version })),
      loading: this.stores.get().some((store) => !isFullyLoaded(store) && !store.failedLoading),
      failures: [...this.failures],
    }),
  );

  readonly lookups = computed(() => this.lookupVersion.get());

  readonly endpointsStatus = computed(
    (): EndpointsReadStatus => ({ ...this.bulkStatus.get(), failures: [...this.bulkFailures] }),
  );

  open() {
    let closed = false;

    this.users += 1;

    if (this.users === 1) this.start();

    return () => {
      if (closed) return;

      closed = true;
      this.users -= 1;

      if (this.users === 0) this.stop();
    };
  }

  private start() {
    let unsubscribe: (() => void) | undefined;
    const stopReaction = reaction(
      () => this.stores.get(),
      (stores) => {
        unsubscribe?.();
        runInAction(() => this.failures.clear());
        unsubscribe = this.dependencies.subscribeStores(stores, {
          followAllNamespaces: true,
          onLoadFailure: (error) =>
            runInAction(() => {
              const message = toKubeRequestError(error).message;

              if (!this.failures.includes(message)) this.failures.push(message);
            }),
        });
      },
      { fireImmediately: true },
    );

    this.stopWatching = () => {
      stopReaction();
      unsubscribe?.();
    };
  }

  // What was read for the open page is read again when the page is opened again: Services may have come or gone since.
  private stop() {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.forget();
  }

  private forget() {
    this.generation += 1;
    this.pending.clear();
    this.clearBulk();
    runInAction(() => {
      this.serviceLookups.clear();
      this.endpointsOf.clear();
      this.expanded.clear();
      this.bulkMode.set("off");
      this.lookupVersion.set(this.lookupVersion.get() + 1);
    });
  }

  private clearBulk() {
    this.bulkGeneration += 1;
    this.attempted.clear();
    runInAction(() => {
      this.bulkEndpoints.clear();
      this.bulkNamespaces.clear();
      this.bulkFailures.clear();
      this.bulkStatus.set({ reading: false, count: 0, truncated: false });
    });
  }

  whenLoaded(timeoutMs: number) {
    return when(() => !this.status.get().loading, { timeout: timeoutMs }).catch(() => {});
  }

  whenServicesRead(keys: readonly string[], timeoutMs: number) {
    const missing = keys.filter((key) => {
      const [namespace, name] = key.split("/", 2);

      return this.service(namespace, name) === undefined;
    });

    return when(() => missing.every((key) => this.serviceLookups.has(key)), { timeout: timeoutMs }).catch(() => {});
  }

  private itemsOf<T>(kind: GatewayApiKind): T[] {
    const resource = this.gatewayResources.get().find((candidate) => candidate.kind === kind);

    return (resource?.store.items.slice() ?? []) as unknown as T[];
  }

  inputs(): TrafficInputs {
    const routes = this.gatewayResources
      .get()
      .filter(({ kind }) => isRouteKind(kind))
      .flatMap(({ kind, store }) =>
        (store.items as unknown as RouteObject[]).map(
          (route) => ({ kind, metadata: route.metadata, spec: route.spec, status: route.status }) as RouteObject,
        ),
      );
    const namespaces = this.dependencies.namespaces.isLoaded
      ? (this.dependencies.namespaces.items as unknown as NamespaceObject[])
      : undefined;

    return {
      gatewayClasses: this.itemsOf<GatewayClassObject>("GatewayClass"),
      gateways: this.itemsOf<GatewayObject>("Gateway"),
      routes,
      referenceGrants: this.itemsOf<ReferenceGrantObject>("ReferenceGrant"),
      ingresses: this.dependencies.ingresses.items.slice() as unknown as IngressObject[],
      ingressClasses: this.dependencies.ingressClasses.items.slice() as unknown as IngressClassObject[],
      ...(namespaces ? { namespaces } : {}),
      service: (namespace, name) => this.service(namespace, name),
      endpoints: this.mergedEndpoints(),
      ...(this.bulkMode.get() !== "off"
        ? {
            endpointsRead: {
              namespaces: new Set(this.bulkNamespaces),
              onlyNotReady: this.bulkMode.get() === "not-ready",
            },
          }
        : {}),
    };
  }

  /** What the user expanded one by one is shown whole, over what the selector shows of every Service. */
  private mergedEndpoints() {
    const onlyNotReady = this.bulkMode.get() === "not-ready";
    const merged = new Map<string, ServiceEndpoints>();

    if (this.bulkMode.get() !== "off") {
      for (const [key, endpoints] of this.bulkEndpoints) merged.set(key, { ...endpoints, onlyNotReady });
    }

    for (const [key, endpoints] of this.endpointsOf) merged.set(key, endpoints);

    return merged;
  }

  private service(namespace: string, name: string): ServiceLookup | undefined {
    const key = `${namespace}/${name}`;
    const known = this.serviceLookups.get(key);

    if (known) return known;

    const fromStore = this.dependencies.services.getByName(name, namespace) as unknown as ServiceObject | undefined;

    if (fromStore) return { state: "found", service: fromStore };

    if (!this.pending.has(key)) {
      this.pending.add(key);
      queueMicrotask(() => void this.readPending());
    }

    return undefined;
  }

  private async readPending() {
    if (this.reading || this.pending.size === 0) return;

    this.reading = true;

    const generation = this.generation;
    const byNamespace = new Map<string, string[]>();

    for (const key of this.pending) {
      const [namespace, name] = key.split("/", 2);

      byNamespace.set(namespace, [...(byNamespace.get(namespace) ?? []), name]);
    }

    this.pending.clear();

    const found = new Map<string, ServiceLookup>();
    const singles: [string, string][] = [];

    try {
      for (const [namespace, names] of byNamespace) {
        if (names.length < listNamespaceFrom) {
          singles.push(...names.map((name): [string, string] => [namespace, name]));
          continue;
        }

        try {
          const list = (await this.dependencies.get(`/api/v1/namespaces/${encodeURIComponent(namespace)}/services`, {
            limit: servicesPerList,
          })) as { items?: ServiceObject[]; metadata?: { continue?: string } };
          const listed = new Map((list.items ?? []).map((service) => [service.metadata.name, service]));
          const complete = !list.metadata?.continue;

          for (const name of names) {
            const service = listed.get(name);

            if (service) found.set(`${namespace}/${name}`, { state: "found", service });
            else if (complete) found.set(`${namespace}/${name}`, { state: "missing" });
            else singles.push([namespace, name]);
          }
        } catch (error) {
          for (const name of names) found.set(`${namespace}/${name}`, this.unreadable(error, namespace));
        }
      }

      for (let start = 0; start < singles.length; start += concurrentReads) {
        await Promise.all(
          singles.slice(start, start + concurrentReads).map(async ([namespace, name]) => {
            try {
              const service = (await this.dependencies.get(
                `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`,
              )) as ServiceObject;

              found.set(`${namespace}/${name}`, { state: "found", service });
            } catch (error) {
              found.set(
                `${namespace}/${name}`,
                toKubeRequestError(error).code === 404 ? { state: "missing" } : this.unreadable(error, namespace),
              );
            }
          }),
        );
      }
    } finally {
      this.reading = false;
    }

    if (generation === this.generation) {
      runInAction(() => {
        for (const [key, lookup] of found) this.serviceLookups.set(key, lookup);
        this.lookupVersion.set(this.lookupVersion.get() + 1);
      });
    }

    if (this.pending.size) void this.readPending();
  }

  private unreadable(error: unknown, namespace: string): ServiceLookup {
    const failure = toKubeRequestError(error);

    return {
      state: "unknown",
      reason:
        failure.code === 403
          ? `You may not read the Services of ${namespace}.`
          : `It could not be read: ${failure.message}`,
    };
  }

  selfLinkOf(ref: GraphObjectRef) {
    const resource = resolveResource(this.dependencies.knownResources(), ref.kind, ref.apiGroup);

    try {
      return resource ? objectPath(resource, ref.name, ref.namespace) : undefined;
    } catch {
      return undefined;
    }
  }

  isExpanded(serviceKey: string) {
    return this.expanded.has(serviceKey);
  }

  expand(serviceKey: string) {
    runInAction(() => this.expanded.add(serviceKey));
    this.readEndpoints(serviceKey);
  }

  collapse(serviceKey: string) {
    runInAction(() => {
      this.expanded.delete(serviceKey);
      this.endpointsOf.delete(serviceKey);
      this.lookupVersion.set(this.lookupVersion.get() + 1);
    });
  }

  // One list at a time: a user expanding many Services in a row does not start as many lists at once.
  private readEndpoints(serviceKey: string) {
    const generation = this.generation;

    this.endpointQueue = this.endpointQueue.then(async () => {
      if (generation !== this.generation || !this.expanded.has(serviceKey)) return;

      const [namespace, name] = serviceKey.split("/", 2);
      let endpoints: ServiceEndpoints;

      try {
        const slices = asList(
          await this.dependencies.get(
            `/apis/discovery.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/endpointslices`,
            {
              labelSelector: `kubernetes.io/service-name=${name}`,
            },
          ),
        );
        endpoints = { endpoints: endpointsOfSlices(slices) };
      } catch (error) {
        endpoints = { endpoints: [], error: toKubeRequestError(error).message };
      }

      if (generation !== this.generation || !this.expanded.has(serviceKey)) return;

      runInAction(() => {
        this.endpointsOf.set(serviceKey, endpoints);
        this.lookupVersion.set(this.lookupVersion.get() + 1);
      });
    });
  }

  refresh() {
    this.generation += 1;
    this.pending.clear();
    runInAction(() => {
      this.serviceLookups.clear();
      this.lookupVersion.set(this.lookupVersion.get() + 1);
    });

    for (const key of this.expanded) this.readEndpoints(key);

    this.clearBulk();
    this.readBulk();
  }

  showEndpoints(mode: EndpointsMode, namespaces: readonly string[]) {
    this.wanted = namespaces;

    if (mode === "off") {
      if (this.bulkMode.get() !== "off") this.clearBulk();
    }

    runInAction(() => {
      this.bulkMode.set(mode);
      this.lookupVersion.set(this.lookupVersion.get() + 1);
    });

    if (mode !== "off") this.readBulk();
  }

  // One namespace at a time through the queue the per-Service reads use: Refresh and a change of the view
  // never start lists beside each other.
  private readBulk() {
    const generation = this.generation;
    const bulkGeneration = this.bulkGeneration;
    const current = () => generation === this.generation && bulkGeneration === this.bulkGeneration;

    this.endpointQueue = this.endpointQueue.then(async () => {
      const todo = this.wanted.filter((namespace) => !this.attempted.has(namespace));

      if (!current() || this.bulkMode.get() === "off" || todo.length === 0) return;

      for (const namespace of todo) this.attempted.add(namespace);

      runInAction(() => this.bulkStatus.set({ ...this.bulkStatus.get(), reading: true }));

      const budget = { left: maxEndpointsRead - this.bulkStatus.get().count, truncated: false };
      const grouped = new Map<string, Record<string, any>[]>();
      const complete = new Set<string>();
      const failures: string[] = [];

      try {
        if (todo.length >= clusterWideFrom) {
          try {
            const slices = await this.readSlices("/apis/discovery.k8s.io/v1/endpointslices", budget, current);

            this.group(slices, grouped);

            // A cluster-wide read cut short is complete for no namespace.
            if (!budget.truncated) for (const namespace of todo) complete.add(namespace);
          } catch {
            // The user may not list the whole cluster: read the namespaces one by one instead.
            grouped.clear();
          }
        }

        if (complete.size === 0) {
          for (const namespace of todo) {
            if (!current() || budget.left <= 0) {
              budget.truncated = true;
              this.attempted.delete(namespace);
              continue;
            }

            try {
              const before = budget.truncated;
              const slices = await this.readSlices(
                `/apis/discovery.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/endpointslices`,
                budget,
                current,
              );

              this.group(slices, grouped);

              if (budget.truncated === before) complete.add(namespace);
            } catch (error) {
              const failure = toKubeRequestError(error);

              failures.push(
                failure.code === 403
                  ? `You may not read the EndpointSlices of ${namespace}.`
                  : `The EndpointSlices of ${namespace} could not be read: ${failure.message}`,
              );
            }
          }
        }
      } finally {
        if (current()) {
          runInAction(() => {
            let added = 0;

            for (const [key, slices] of grouped) {
              const endpoints = endpointsOfSlices(slices);

              added += endpoints.length;
              this.bulkEndpoints.set(key, { endpoints });
            }

            for (const namespace of complete) this.bulkNamespaces.add(namespace);

            for (const failure of failures) if (!this.bulkFailures.includes(failure)) this.bulkFailures.push(failure);

            const status = this.bulkStatus.get();

            this.bulkStatus.set({
              reading: false,
              count: status.count + added,
              truncated: status.truncated || budget.truncated,
            });
            this.lookupVersion.set(this.lookupVersion.get() + 1);
          });
        }
      }
    });
  }

  private group(slices: Record<string, any>[], into: Map<string, Record<string, any>[]>) {
    for (const slice of slices) {
      const service = slice.metadata?.labels?.["kubernetes.io/service-name"];

      if (!service) continue;

      const key = `${slice.metadata.namespace}/${service}`;

      into.set(key, [...(into.get(key) ?? []), slice]);
    }
  }

  /** The EndpointSlices that belong to a Service, a page at a time, until the budget of endpoints is spent. */
  private async readSlices(
    path: string,
    budget: { left: number; truncated: boolean },
    current: () => boolean,
  ): Promise<Record<string, any>[]> {
    const slices: Record<string, any>[] = [];
    let next: string | undefined;

    do {
      const page = (await this.dependencies.get(path, {
        labelSelector: "kubernetes.io/service-name",
        limit: slicesPerPage,
        ...(next ? { continue: next } : {}),
      })) as { items?: Record<string, any>[]; metadata?: { continue?: string } };

      for (const slice of page.items ?? []) {
        slices.push(slice);
        budget.left -= ((slice.endpoints as unknown[] | undefined) ?? []).length;
      }

      next = page.metadata?.continue || undefined;

      if (next && budget.left <= 0) {
        budget.truncated = true;
        break;
      }
    } while (next && current());

    return slices;
  }
}

const trafficMapSourceInjectable = getInjectable({
  id: "traffic-map-source",
  instantiate: (di): TrafficMapSource => {
    const hostedCluster = di.inject(hostedClusterInjectable);
    const apiManager = di.inject(apiManagerInjectable);
    const subscribeStores = di.inject(subscribeStoresInjectable);
    // Without the frame's notification of a 403: a Service the user may not read is a note on the map.
    const api = di.inject(createKubeJsonApiInjectable)({
      serverAddress: di.inject(apiBaseServerAddressInjectionToken),
      apiBase: apiKubePrefix,
    });

    return new TrafficMapSourceImpl({
      knownResources: () => hostedCluster?.knownResources ?? [],
      getStore: (apiBase) => apiManager.getStore(apiBase) as AnyStore | undefined,
      ingresses: di.inject(ingressStoreInjectable) as unknown as AnyStore,
      ingressClasses: di.inject(ingressClassStoreInjectable) as unknown as AnyStore,
      services: di.inject(serviceStoreInjectable) as unknown as AnyStore,
      namespaces: di.inject(namespaceStoreInjectable) as unknown as AnyStore,
      subscribeStores: (stores, options) => subscribeStores(stores, options),
      get: (path, query) => api.get(path, query ? { query } : undefined),
    });
  },
});

export default trafficMapSourceInjectable;
