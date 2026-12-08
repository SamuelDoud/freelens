/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { action, computed, observable } from "mobx";
import { NameSelection } from "../../../renderer/components/namespaces/name-selection";
import { namespaceSelectFilterModelFor } from "../../../renderer/components/namespaces/namespace-select-filter-model/namespace-select-filter-model";

import type { IObservableValue } from "mobx";

import type { IsSelectionModifierKey } from "../../../renderer/components/namespaces/namespace-select-filter-model/is-selection-modifier-key.injectable";
import type {
  NamespaceSelectFilterModel,
  NamespaceSelection,
} from "../../../renderer/components/namespaces/namespace-select-filter-model/namespace-select-filter-model";
import type { EndpointsMode } from "./traffic-map-source.injectable";

export interface StoredTrafficMapView {
  namespaces: string[];
  endpoints: EndpointsMode;
}

export interface TrafficMapViewStorage {
  get: () => StoredTrafficMapView;
  merge: (change: Partial<StoredTrafficMapView>) => void;
}

/** One name at a time, or none: a selection that works as the namespace filter's does for a single choice. */
class SingleSelection implements NamespaceSelection {
  readonly context: { readonly contextNamespaces: string[]; readonly allNamespaces: string[] };

  constructor(
    private readonly value: { get: () => string; set: (value: string) => void },
    all: () => readonly string[],
  ) {
    this.context = {
      get contextNamespaces() {
        const current = value.get();

        return current ? [current] : [];
      },
      get allNamespaces() {
        return [...all()];
      },
    };
  }

  get areAllSelectedImplicitly() {
    return !this.value.get();
  }

  @action selectAll() {
    this.value.set("");
  }

  @action selectSingle(name: string) {
    this.value.set(name);
  }

  @action toggleSingle(name: string) {
    this.value.set(this.value.get() === name ? "" : name);
  }
}

export const endpointModes: readonly Exclude<EndpointsMode, "off">[] = ["all", "not-ready"];

export const endpointModeLabels: Record<EndpointsMode, string> = {
  off: "No endpoints",
  all: "All endpoints",
  "not-ready": "Not-ready endpoints",
};

/**
 * The page's three filters, in the namespace filter's own component and model: the namespaces to show, one
 * Gateway, and which endpoints to show for every Service. The namespaces and the endpoints are remembered for
 * the cluster.
 */
export class TrafficMapFilters {
  private readonly namespaceNames: IObservableValue<readonly string[]> = observable.box([], { deep: false });
  private readonly gatewayIds: IObservableValue<readonly string[]> = observable.box([], { deep: false });
  private readonly gatewayLabels = observable.map<string, string>({}, { deep: false });
  private readonly gatewayId = observable.box("");

  readonly namespaces: NameSelection;
  readonly gateway: SingleSelection;
  readonly endpoints: SingleSelection;
  readonly namespaceModel: NamespaceSelectFilterModel;
  readonly gatewayModel: NamespaceSelectFilterModel;
  readonly endpointsModel: NamespaceSelectFilterModel;

  constructor(
    private readonly storage: TrafficMapViewStorage,
    isSelectionModifierKey: IsSelectionModifierKey,
  ) {
    this.namespaces = new NameSelection(
      {
        get: () => storage.get().namespaces ?? [],
        set: (namespaces) => storage.merge({ namespaces }),
      },
      () => this.namespaceNames.get(),
    );
    this.gateway = new SingleSelection(this.gatewayId, () => this.gatewayIds.get());
    this.endpoints = new SingleSelection(
      {
        get: () => (this.mode === "off" ? "" : this.mode),
        set: (value) => storage.merge({ endpoints: (value || "off") as EndpointsMode }),
      },
      () => endpointModes,
    );
    this.namespaceModel = namespaceSelectFilterModelFor({
      context: this.namespaces.context,
      namespaceStore: this.namespaces,
      isSelectionModifierKey,
    });
    this.gatewayModel = namespaceSelectFilterModelFor({
      context: this.gateway.context,
      namespaceStore: this.gateway,
      isSelectionModifierKey,
      presentation: {
        allLabel: "All Gateways",
        icon: "hub",
        labelOf: (id) => this.gatewayLabels.get(id) ?? id,
        testIdPrefix: "traffic-map-gateway-option",
      },
    });
    this.endpointsModel = namespaceSelectFilterModelFor({
      context: this.endpoints.context,
      namespaceStore: this.endpoints,
      isSelectionModifierKey,
      presentation: {
        allLabel: endpointModeLabels.off,
        icon: "device_hub",
        labelOf: (mode) => endpointModeLabels[mode as EndpointsMode] ?? mode,
        testIdPrefix: "traffic-map-endpoints-option",
      },
    });
  }

  get mode(): EndpointsMode {
    const mode = this.storage.get().endpoints;

    return mode === "all" || mode === "not-ready" ? mode : "off";
  }

  /** The gateway chosen, if it is still on the map. */
  @computed get gatewayFilter(): string {
    const id = this.gatewayId.get();

    return this.gatewayIds.get().includes(id) ? id : "";
  }

  /** What the page offers to choose from, as the graph has it now. */
  @action offer(namespaces: readonly string[], gateways: readonly { id: string; label: string }[]) {
    this.namespaceNames.set(namespaces);
    this.gatewayIds.set(gateways.map(({ id }) => id));
    this.gatewayLabels.replace(gateways.map(({ id, label }) => [id, label] as const));
  }

  /** Moves the view to the namespace of a node that the filters hide. */
  @action showNamespace(namespace: string) {
    this.gatewayId.set("");
    if (namespace) this.namespaces.selectSingle(namespace);
    else this.namespaces.selectAll();
  }

  namespacePlaceholder = () => {
    if (this.namespaces.areAllSelectedImplicitly) return "All namespaces";

    const names = this.namespaces.selected;

    return `${names.length === 1 ? "Namespace" : "Namespaces"}: ${names.join(", ")}`;
  };

  gatewayPlaceholder = () =>
    this.gatewayFilter
      ? `Gateway: ${this.gatewayLabels.get(this.gatewayFilter) ?? this.gatewayFilter}`
      : "All Gateways";

  endpointsPlaceholder = () => endpointModeLabels[this.mode];
}
