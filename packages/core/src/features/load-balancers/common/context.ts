/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { K8sObject } from "./objects";

/**
 * What the analysis knows of the cluster around one load balancer. Every list is optional: one that
 * is not loaded, or that the user may not read, leaves out what needs it rather than guess.
 */
export interface LbContext {
  readonly now: number;
  /** Whether the cluster serves a kind of a group (any kind of it when `kind` is undefined). */
  readonly served: (group: string, kind?: string) => boolean;
  /** The cloud whose credentials are tied to the cluster; the cloud parts are read only then. */
  readonly cloud?: "aws" | "gcp" | "azure";
  /**
   * Every LoadBalancer Service of the cluster, and whatever other Services are known; undefined when
   * the LoadBalancer Services are not all known.
   */
  readonly services?: readonly K8sObject[];
  /**
   * One Service by name, where `services` is not the whole cluster: null when it does not exist,
   * undefined when it is not known. Without it, `services` is taken as every Service of the cluster.
   */
  readonly lookupService?: (namespace: string, name: string) => K8sObject | null | undefined;
  readonly nodes?: readonly K8sObject[];
  /** The pods a Service selects; undefined when the pods are not known. */
  readonly podsOf?: (service: K8sObject) => readonly K8sObject[] | undefined;
  /** The pods of kube-system, for implementations that run there as plain pods (kube-vip, k3s ServiceLB). */
  readonly systemPods?: readonly K8sObject[];
  readonly metallbPools?: readonly K8sObject[];
  readonly l2Statuses?: readonly K8sObject[];
  readonly ciliumPools?: readonly K8sObject[];
  readonly targetGroupBindings?: readonly K8sObject[];
  readonly ingressClasses?: readonly K8sObject[];
  readonly routes?: readonly K8sObject[];
}
