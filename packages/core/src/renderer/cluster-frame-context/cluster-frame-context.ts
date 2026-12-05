/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { NamespaceWatchBudget } from "../../common/k8s-api/namespace-watch-budget";
import type { KubeApiResourceDescriptor } from "../../common/rbac";

/**
 * This type is used for KubeObjectStores
 */
export interface ClusterContext {
  readonly allNamespaces: string[]; // available / allowed namespaces from cluster.ts
  readonly contextNamespaces: string[]; // selected by user (see: namespace-select.tsx)
  readonly hasSelectedAll: boolean;

  isLoadingAll(namespaces: string[]): boolean;
  /**
   * Whether the user may watch the resource in all namespaces with one request. Without a
   * resource, whether they may with every namespaced resource.
   */
  isGlobalWatchEnabled(resource?: KubeApiResourceDescriptor): boolean;
  /**
   * Whether the user may list the resource in all namespaces with one request. Without a
   * resource, whether they may with every namespaced resource.
   */
  isGlobalListEnabled(resource?: KubeApiResourceDescriptor): boolean;
  /**
   * Whether the store of the resource may list it in the namespace. False for a namespace known
   * to refuse it, which is then left out of a load, not even reported as a failure. Unknown means
   * allowed; a context without the method allows everything.
   */
  mayList?(resource: KubeApiResourceDescriptor, namespace: string): boolean;
  /** Told by a store that the API server refused to list the resource in the namespace */
  noteForbidden?(resource: KubeApiResourceDescriptor, namespace: string): void;
  /** The watches of single namespaces the cluster may open, shared by its stores */
  readonly namespaceWatchBudget?: NamespaceWatchBudget;
}
