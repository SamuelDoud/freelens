/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed, observable, reaction, runInAction, toJS, when } from "mobx";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import { isFullyLoaded } from "../../../common/k8s-api/is-fully-loaded";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import namespaceStoreInjectable from "../../../renderer/components/namespaces/store.injectable";
import networkPolicyStoreInjectable from "../../../renderer/components/network-policies/store.injectable";
import subscribeStoresInjectable from "../../../renderer/kube-watch-api/subscribe-stores.injectable";
import { objectPath, resolveResource } from "../../ai-chat/renderer/resources";
import { toKubeRequestError } from "../../change-records/renderer/kube-access";
import { detectNetworkPlugin } from "../common/cni";
import { compilePolicies } from "../common/evaluate";
import { optionalPolicyKinds, unevaluatedPolicyKinds } from "../common/kinds";
import { podEndpointOf } from "../common/pods";
import reachabilityApiInjectable from "./reachability-api.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { IComputedValue } from "mobx";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { KubeApiResource } from "../../../common/rbac";
import type { SubscribableStore } from "../../../renderer/kube-watch-api/kube-watch-api";
import type { DaemonSetObject, NetworkPlugin } from "../common/cni";
import type { EvaluationContext } from "../common/compiled";
import type { PolicySet } from "../common/evaluate";
import type { OptionalPolicyKind } from "../common/kinds";
import type { Labels, PodEndpoint, PolicyKind, PolicyObjects, PolicyRef, RawPolicy } from "../common/model";
import type { PodObject } from "../common/pods";

type AnyStore = KubeObjectStore<KubeObject, any, any>;

/** A kind served without a store, as an aggregated API, is listed page by page up to this many. */
const maxListed = 5000;
const pageSize = 500;
const dnsWait = 5000;

export interface KindStatus {
  readonly kind: PolicyKind;
  readonly apiVersion: string;
  readonly count: number;
}

export interface ReachabilityStatus {
  readonly kinds: readonly KindStatus[];
  readonly loading: boolean;
  /** The lists that failed, such as one the user may not read. */
  readonly failures: readonly string[];
  /** Policy kinds the cluster serves that the evaluator does not evaluate. */
  readonly notEvaluated: readonly string[];
  /** Kinds of which only the first part was read. */
  readonly truncated: readonly string[];
  /** Undefined until the DaemonSets were read. */
  readonly plugin?: NetworkPlugin;
}

export interface PodList {
  readonly pods: readonly PodObject[];
  /** How many more the namespace has, when the list stopped at its limit. */
  readonly more: number;
}

export interface ReachabilitySource {
  /** Lists and watches the policies until the function it returns is called. */
  open(): () => void;
  readonly status: IComputedValue<ReachabilityStatus>;
  /** The policies as they are now; observed, it follows the watched lists. */
  readonly objects: IComputedValue<PolicyObjects>;
  readonly policies: IComputedValue<PolicySet>;
  /** The labels of every namespace the user can see; observed, it follows the namespaces. */
  readonly namespaceLabels: IComputedValue<ReadonlyMap<string, Labels>>;
  readonly context: EvaluationContext;
  /** The namespaces the user can see, by name. */
  namespaces(): readonly string[];
  readPod(namespace: string, name: string): Promise<PodObject>;
  listPods(namespace: string, limit: number, labelSelector?: string): Promise<PodList>;
  /** The cluster DNS pods, read once while open. */
  dnsPods(): Promise<readonly PodEndpoint[]>;
  whenLoaded(timeoutMs: number): Promise<void>;
  selfLinkOf(ref: PolicyRef): string | undefined;
  refresh(): void;
}

interface Dependencies {
  knownResources: () => readonly KubeApiResource[];
  getStore: (apiBase: string) => AnyStore | undefined;
  networkPolicies: AnyStore;
  namespaces: AnyStore;
  subscribeStores: (
    stores: SubscribableStore[],
    options: { followAllNamespaces: boolean; onLoadFailure: (error: unknown) => void },
  ) => () => void;
  get: (path: string, query?: Record<string, string | number>) => Promise<unknown>;
}

interface Served {
  readonly kind: OptionalPolicyKind;
  readonly apiBase: string;
  readonly apiVersion: string;
  readonly store?: AnyStore;
}

const asRaw = (object: KubeObject): RawPolicy => {
  const raw = object as unknown as { spec?: unknown; specs?: unknown };

  return {
    metadata: { name: object.getName(), ...(object.getNs() ? { namespace: object.getNs() } : {}) },
    ...(raw.spec !== undefined ? { spec: toJS(raw.spec) } : {}),
    ...(raw.specs !== undefined ? { specs: toJS(raw.specs) } : {}),
  };
};

export class ReachabilitySourceImpl implements ReachabilitySource {
  private users = 0;
  private stopWatching?: () => void;
  private generation = 0;
  private readonly failures = observable.array<string>([], { deep: false });
  private readonly listed = observable.map<string, readonly RawPolicy[]>({}, { deep: false });
  private readonly truncated = observable.array<string>([], { deep: false });
  private readonly listing = observable.box(0);
  private readonly plugin = observable.box<NetworkPlugin | undefined>(undefined, { deep: false });
  private dns?: Promise<readonly PodEndpoint[]>;

  constructor(private readonly dependencies: Dependencies) {}

  /** The optional kinds the cluster serves, in the group each prefers, with a store where there is one. */
  private readonly served = computed(
    (): Served[] => {
      const resources = this.dependencies.knownResources();

      return optionalPolicyKinds.flatMap((kind) => {
        const candidates = kind.groups.flatMap((group) =>
          resources
            .filter((resource) => resource.group === group && resource.apiName === kind.plural)
            .slice(0, 1)
            .map((resource) => {
              const apiBase = `/apis/${group}/${resource.version}/${kind.plural}`;

              return {
                kind,
                apiBase,
                apiVersion: `${group}/${resource.version}`,
                store: this.dependencies.getStore(apiBase),
              };
            }),
        );

        // A group with a store is watched; one without, such as an aggregated API, is listed once.
        const [chosen] = [...candidates.filter(({ store }) => store), ...candidates];

        return chosen ? [chosen] : [];
      });
    },
    {
      equals: (left, right) =>
        left.length === right.length &&
        left.every((served, index) => served.apiBase === right[index].apiBase && served.store === right[index].store),
    },
  );

  private readonly stores = computed(
    () => [this.dependencies.networkPolicies, ...this.served.get().flatMap(({ store }) => (store ? [store] : []))],
    { equals: (left, right) => left.length === right.length && left.every((store, index) => store === right[index]) },
  );

  readonly namespaceLabels = computed((): ReadonlyMap<string, Labels> => {
    const labels = new Map<string, Labels>();

    for (const namespace of this.dependencies.namespaces.items)
      labels.set(namespace.getName(), (namespace.metadata.labels ?? {}) as Labels);

    return labels;
  });

  readonly context: EvaluationContext = {
    namespaceLabels: (name) => this.namespaceLabels.get().get(name),
  };

  readonly objects = computed((): PolicyObjects => {
    const objects: Record<string, readonly RawPolicy[]> = {
      networkPolicies: this.dependencies.networkPolicies.items.map(asRaw),
    };

    for (const { kind, apiBase, store } of this.served.get()) {
      objects[kind.field] = store ? store.items.map(asRaw) : (this.listed.get(apiBase) ?? []);
    }

    return objects as unknown as PolicyObjects;
  });

  readonly policies = computed(() => compilePolicies(this.objects.get()));

  readonly status = computed((): ReachabilityStatus => {
    const objects = this.objects.get();
    const known = this.dependencies.knownResources();

    return {
      kinds: [
        { kind: "NetworkPolicy" as const, apiVersion: "networking.k8s.io/v1", count: objects.networkPolicies.length },
        ...this.served.get().map(({ kind, apiVersion }) => ({
          kind: kind.kind,
          apiVersion,
          count: objects[kind.field]?.length ?? 0,
        })),
      ],
      loading:
        this.stores.get().some((store) => !isFullyLoaded(store) && !store.failedLoading) || this.listing.get() > 0,
      failures: [...this.failures],
      notEvaluated: unevaluatedPolicyKinds
        .filter(({ group, plural }) =>
          known.some((resource) => resource.group === group && resource.apiName === plural),
        )
        .map(({ kind }) => kind),
      truncated: [...this.truncated],
      ...(this.plugin.get() ? { plugin: this.plugin.get() } : {}),
    };
  });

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

  private fail(error: unknown) {
    const message = toKubeRequestError(error).message;

    runInAction(() => {
      if (!this.failures.includes(message)) this.failures.push(message);
    });
  }

  private start() {
    let unsubscribe: (() => void) | undefined;
    const stopStores = reaction(
      () => this.stores.get(),
      (stores) => {
        unsubscribe?.();
        unsubscribe = this.dependencies.subscribeStores(stores, {
          followAllNamespaces: true,
          onLoadFailure: (error) => this.fail(error),
        });
      },
      { fireImmediately: true },
    );
    const stopLists = reaction(
      () => this.served.get().filter(({ store }) => !store),
      (unstored) => {
        for (const served of unstored) {
          if (!this.listed.has(served.apiBase)) void this.list(served);
        }
      },
      { fireImmediately: true },
    );

    void this.readPlugin();

    this.stopWatching = () => {
      stopStores();
      stopLists();
      unsubscribe?.();
    };
  }

  // Closed, it forgets what it read: policies, the plugin and the DNS pods may have changed by the next time.
  private stop() {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.generation += 1;
    this.dns = undefined;
    runInAction(() => {
      this.listed.clear();
      this.truncated.clear();
      this.failures.clear();
      this.plugin.set(undefined);
    });
  }

  private async list(served: Served) {
    const generation = this.generation;
    const items: RawPolicy[] = [];
    let more = 0;

    runInAction(() => this.listing.set(this.listing.get() + 1));

    try {
      let next: string | undefined;

      do {
        const page = (await this.dependencies.get(served.apiBase, {
          limit: pageSize,
          ...(next ? { continue: next } : {}),
        })) as { items?: RawPolicy[]; metadata?: { continue?: string; remainingItemCount?: number } };

        items.push(
          ...(page.items ?? []).map((item) => ({ metadata: item.metadata, spec: item.spec, specs: item.specs })),
        );
        next = page.metadata?.continue || undefined;
        more = page.metadata?.remainingItemCount ?? (next ? 1 : 0);
      } while (next && items.length < maxListed);
    } catch (error) {
      if (generation === this.generation) this.fail(error);
    } finally {
      runInAction(() => this.listing.set(this.listing.get() - 1));
    }

    if (generation !== this.generation) return;

    runInAction(() => {
      this.listed.set(served.apiBase, items);
      if (more > 0) this.truncated.push(`${served.kind.kind}: the first ${items.length} of more`);
    });
  }

  private async readPlugin() {
    const generation = this.generation;
    let plugin: NetworkPlugin;

    try {
      const list = (await this.dependencies.get("/apis/apps/v1/daemonsets", { limit: 500 })) as {
        items?: DaemonSetObject[];
      };

      plugin = detectNetworkPlugin(list.items ?? []);
    } catch (error) {
      plugin = {
        enforcement: "unknown",
        note: `The DaemonSets could not be read (${toKubeRequestError(error).message}), so whether the cluster enforces these policies is not known.`,
      };
    }

    if (generation === this.generation) runInAction(() => this.plugin.set(plugin));
  }

  namespaces() {
    return this.dependencies.namespaces.items.map((namespace) => namespace.getName()).sort();
  }

  async readPod(namespace: string, name: string) {
    return (await this.dependencies.get(
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`,
    )) as PodObject;
  }

  async listPods(namespace: string, limit: number, labelSelector?: string): Promise<PodList> {
    const list = (await this.dependencies.get(`/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`, {
      limit,
      ...(labelSelector ? { labelSelector } : {}),
    })) as { items?: PodObject[]; metadata?: { continue?: string; remainingItemCount?: number } };

    return {
      pods: list.items ?? [],
      more: list.metadata?.remainingItemCount ?? (list.metadata?.continue ? 1 : 0),
    };
  }

  // A slow list does not hold the answer up: without the DNS pods it only lacks its DNS line.
  dnsPods() {
    this.dns ??= Promise.race([
      this.listPods("kube-system", 3, "k8s-app=kube-dns")
        .then(({ pods }) => pods.map(podEndpointOf))
        .catch(() => []),
      new Promise<readonly PodEndpoint[]>((resolve) => setTimeout(() => resolve([]), dnsWait)),
    ]);

    return this.dns;
  }

  whenLoaded(timeoutMs: number) {
    return when(() => !this.status.get().loading && this.plugin.get() !== undefined, { timeout: timeoutMs }).catch(
      () => {},
    );
  }

  selfLinkOf(ref: PolicyRef) {
    const known = this.dependencies.knownResources();
    const resource =
      ref.kind === "NetworkPolicy"
        ? resolveResource(known, "NetworkPolicy", "networking.k8s.io")
        : (() => {
            const served = this.served.get().find(({ kind }) => kind.kind === ref.kind);

            return (
              served && resolveResource(known, served.apiBase.split("/").at(-1) ?? "", served.apiVersion.split("/")[0])
            );
          })();
    const name = ref.name.replace(/ \(spec \d+\)$/, "");

    try {
      return resource ? objectPath(resource, name, ref.namespace) : undefined;
    } catch {
      return undefined;
    }
  }

  refresh() {
    this.generation += 1;
    this.dns = undefined;
    runInAction(() => {
      this.listed.clear();
      this.truncated.clear();
      this.failures.clear();
    });

    for (const served of this.served.get()) {
      if (!served.store) void this.list(served);
      else void served.store.reloadAll({ force: true });
    }

    void this.dependencies.networkPolicies.reloadAll({ force: true });
    void this.readPlugin();
  }
}

const reachabilitySourceInjectable = getInjectable({
  id: "reachability-source",
  instantiate: (di): ReachabilitySource => {
    const hostedCluster = di.inject(hostedClusterInjectable);
    const apiManager = di.inject(apiManagerInjectable);
    const subscribeStores = di.inject(subscribeStoresInjectable);

    return new ReachabilitySourceImpl({
      knownResources: () => hostedCluster?.knownResources ?? [],
      getStore: (apiBase) => apiManager.getStore(apiBase) as AnyStore | undefined,
      networkPolicies: di.inject(networkPolicyStoreInjectable) as unknown as AnyStore,
      namespaces: di.inject(namespaceStoreInjectable) as unknown as AnyStore,
      subscribeStores: (stores, options) => subscribeStores(stores, options),
      get: di.inject(reachabilityApiInjectable),
    });
  },
});

export default reachabilitySourceInjectable;
