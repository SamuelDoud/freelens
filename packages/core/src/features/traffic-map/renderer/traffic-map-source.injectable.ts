/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { compareShallow, computed, observable, reaction, runInAction, when } from "mobx";
import { apiBaseServerAddressInjectionToken } from "../../../common/k8s-api/api-base-configs";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import createKubeJsonApiInjectable from "../../../common/k8s-api/create-kube-json-api.injectable";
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

const asList = (value: unknown) => ((value as { items?: unknown[] } | undefined)?.items ?? []) as Record<string, any>[];

export class TrafficMapSourceImpl implements TrafficMapSource {
  private users = 0;
  private stopWatching?: () => void;
  private readonly failures = observable.array<string>([], { deep: false });
  private readonly serviceLookups = observable.map<string, ServiceLookup>({}, { deep: false });
  private readonly endpointsOf = observable.map<string, ServiceEndpoints>({}, { deep: false });
  private readonly expanded = observable.set<string>();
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
      loading: this.stores.get().some((store) => !store.isLoaded && !store.failedLoading),
      failures: [...this.failures],
    }),
  );

  readonly lookups = computed(() => this.lookupVersion.get());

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
    runInAction(() => {
      this.serviceLookups.clear();
      this.endpointsOf.clear();
      this.expanded.clear();
      this.lookupVersion.set(this.lookupVersion.get() + 1);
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
      endpoints: new Map(this.endpointsOf),
    };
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

        endpoints = {
          endpoints: [...seen.values()].sort(
            (left, right) => Number(right.ready) - Number(left.ready) || left.name.localeCompare(right.name),
          ),
        };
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
