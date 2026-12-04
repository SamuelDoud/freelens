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
  /** The watches of single namespaces the cluster may open, shared by its stores */
  readonly namespaceWatchBudget?: NamespaceWatchBudget;
}
