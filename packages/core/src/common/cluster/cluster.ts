/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { pick } from "es-toolkit/compat";
import { computed, observable, runInAction, toJS } from "mobx";
import { ClusterMetadataKey, clusterModelIdChecker, updateClusterModelChecker } from "../cluster-types";
import { replaceObservableObject } from "../utils/replace-observable-object";

import type { IObservableValue } from "mobx";

import type { FreelensServerStatus } from "../../features/freelens-server/common/marker";
import type {
  ClusterId,
  ClusterMetadata,
  ClusterModel,
  ClusterPreferences,
  ClusterPrometheusPreferences,
  ClusterState,
  NamespaceListAccess,
  UpdateClusterModel,
} from "../cluster-types";
import type { KubeApiResource } from "../rbac";

export class Cluster {
  /**
   * Unique id for a cluster
   */
  readonly id: ClusterId;

  /**
   * Kubeconfig context name
   */
  readonly contextName = observable.box() as IObservableValue<string>;

  /**
   * Path to kubeconfig
   */
  readonly kubeConfigPath = observable.box() as IObservableValue<string>;

  /**
   * Describes if we can detect that cluster is online
   */
  readonly online = observable.box(false);

  /**
   * Describes if user is able to access cluster resources
   */
  readonly accessible = observable.box(false);

  /**
   * Is cluster instance in usable state
   */
  readonly ready = observable.box(false);

  /**
   * Is cluster disconnected. False if user has selected to connect.
   */
  readonly disconnected = observable.box(true);

  /**
   * Does user have admin like access
   */
  readonly isAdmin = observable.box(false);

  /**
   * Whether the user may watch every namespaced resource in all namespaces with one request, e.g.
   * "/api/v1/services?watch=1". A user who may not can still be allowed to for some resources:
   * see `globalWatchResources`.
   */
  readonly isGlobalWatchEnabled = observable.box(false);
  /** Whether the user may list every namespaced resource in all namespaces with one request */
  readonly isGlobalListEnabled = observable.box(false);

  /**
   * The namespaced resources, formatted as in `resourcesToShow`, that the user may list in all
   * namespaces with one request. Only filled when `isGlobalListEnabled` is false.
   */
  readonly globalListResources = observable.set<string>();
  /** The same as `globalListResources`, for a watch */
  readonly globalWatchResources = observable.set<string>();

  /**
   * What the user may list in each namespace, when the cluster could tell. Absent means unknown,
   * which allows everything: the cluster refuses what it must.
   */
  readonly namespaceListAccess = observable.box<NamespaceListAccess | undefined>(undefined, { deep: false });

  /**
   * Whether the cluster refused to list its namespaces and none were named in the settings. The user
   * then sees no namespaced kind, which the views say.
   */
  readonly namespaceListForbidden = observable.box(false);

  /**
   * The cluster's Freelens server and whether the cluster uses it, once its marker was found
   */
  readonly freelensServer = observable.box<FreelensServerStatus | undefined>(undefined, { deep: false });

  /**
   * Preferences
   */
  readonly preferences = observable.object<ClusterPreferences>({});

  /**
   * Metadata
   */
  readonly metadata = observable.object<ClusterMetadata>({});

  /**
   * List of allowed namespaces verified via K8S::SelfSubjectAccessReview api
   */
  readonly allowedNamespaces = observable.array<string>();

  /**
   * List of accessible namespaces provided by user in the Cluster Settings
   */
  readonly accessibleNamespaces = observable.array<string>();

  /**
   * The list of all known resources associated with this cluster
   */
  readonly knownResources = observable.array<KubeApiResource>([], { deep: false });

  /**
   * The formatting of this is `group.name` or `name` (if in core)
   */
  readonly resourcesToShow = observable.set<string>();

  /**
   * Labels for the catalog entity
   */
  readonly labels = observable.object<Partial<Record<string, string>>>({});

  /**
   * Is cluster available
   */
  readonly available = computed(() => this.accessible.get() && !this.disconnected.get());

  /**
   * Cluster name
   */
  readonly name = computed(() => this.preferences.clusterName || this.contextName.get());

  /**
   * The detected kubernetes distribution
   */
  readonly distribution = computed(() => this.metadata[ClusterMetadataKey.DISTRIBUTION]?.toString() || "unknown");

  /**
   * The detected kubernetes version
   */
  readonly version = computed(() => this.metadata[ClusterMetadataKey.VERSION]?.toString() || "unknown");

  /**
   * Prometheus preferences
   */
  readonly prometheusPreferences = computed(
    () => pick(toJS(this.preferences), "prometheus", "prometheusProvider") as ClusterPrometheusPreferences,
  );

  constructor({ id, ...model }: ClusterModel) {
    const { error } = clusterModelIdChecker.validate({ id });

    if (error) {
      throw error;
    }

    this.id = id;
    this.updateModel(model);
  }

  /**
   * Update cluster data model
   *
   * @param model
   */
  updateModel(model: UpdateClusterModel) {
    // Note: do not assign ID as that should never be updated

    const { error } = updateClusterModelChecker.validate(model, { allowUnknown: true });

    if (error) {
      throw error;
    }

    runInAction(() => {
      this.kubeConfigPath.set(model.kubeConfigPath);
      this.contextName.set(model.contextName);

      if (model.preferences) {
        replaceObservableObject(this.preferences, model.preferences);
      }

      if (model.metadata) {
        replaceObservableObject(this.metadata, model.metadata);
      }

      if (model.accessibleNamespaces) {
        this.accessibleNamespaces.replace(model.accessibleNamespaces);
      }

      if (model.labels) {
        replaceObservableObject(this.labels, model.labels);
      }
    });
  }

  toJSON(): ClusterModel {
    return {
      id: this.id,
      contextName: this.contextName.get(),
      kubeConfigPath: this.kubeConfigPath.get(),
      preferences: toJS(this.preferences),
      metadata: toJS(this.metadata),
      accessibleNamespaces: this.accessibleNamespaces.toJSON(),
      labels: toJS(this.labels),
    };
  }

  /**
   * Serializable cluster-state used for sync btw main <-> renderer
   */
  getState(): ClusterState {
    return {
      online: this.online.get(),
      ready: this.ready.get(),
      disconnected: this.disconnected.get(),
      accessible: this.accessible.get(),
      isAdmin: this.isAdmin.get(),
      allowedNamespaces: this.allowedNamespaces.toJSON(),
      resourcesToShow: this.resourcesToShow.toJSON(),
      knownResources: toJS(this.knownResources),
      isGlobalWatchEnabled: this.isGlobalWatchEnabled.get(),
      isGlobalListEnabled: this.isGlobalListEnabled.get(),
      globalListResources: this.globalListResources.toJSON(),
      globalWatchResources: this.globalWatchResources.toJSON(),
      namespaceListAccess: this.namespaceListAccess.get(),
      namespaceListForbidden: this.namespaceListForbidden.get(),
      freelensServer: this.freelensServer.get(),
    };
  }

  /**
   * @param state cluster state
   */
  setState(state: ClusterState) {
    runInAction(() => {
      this.accessible.set(state.accessible);
      this.allowedNamespaces.replace(state.allowedNamespaces);
      this.resourcesToShow.replace(state.resourcesToShow);
      this.knownResources.replace(state.knownResources);
      this.disconnected.set(state.disconnected);
      this.isAdmin.set(state.isAdmin);
      this.isGlobalWatchEnabled.set(state.isGlobalWatchEnabled);
      this.isGlobalListEnabled.set(state.isGlobalListEnabled ?? false);
      this.globalListResources.replace(state.globalListResources ?? []);
      this.globalWatchResources.replace(state.globalWatchResources ?? []);
      this.namespaceListAccess.set(state.namespaceListAccess);
      this.namespaceListForbidden.set(state.namespaceListForbidden ?? false);
      this.freelensServer.set(state.freelensServer);
      this.online.set(state.online);
      this.ready.set(state.ready);
    });
  }

  // get cluster system meta, e.g. use in "logger"
  getMeta() {
    return {
      id: this.id,
      name: this.contextName.get(),
      ready: this.ready.get(),
      online: this.online.get(),
      accessible: this.accessible.get(),
      disconnected: this.disconnected.get(),
    };
  }
}
