/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudUnavailable } from "../../cloud/common/unavailable";

/**
 * Where the cloud load balancer of an object is, as the cluster tells it: the cluster frame works
 * these out of the objects, and the main process checks them against the proven identity before it
 * calls anything.
 */
export type CloudLbRef =
  /** Target groups the AWS Load Balancer Controller binds, with the Service port each serves. */
  | {
      readonly cloud: "aws";
      readonly type: "target-groups";
      readonly targetGroups: readonly { readonly arn: string; readonly label: string }[];
    }
  /** A load balancer known by its name: from its address, or the name in-tree Kubernetes gives it. */
  | {
      readonly cloud: "aws";
      readonly type: "load-balancer";
      readonly name: string;
      readonly classic: boolean;
      /** The tag `kubernetes.io/service-name` must say this Service, as "namespace/name". */
      readonly service?: string;
    }
  /** The network endpoint groups of a Service, from its `cloud.google.com/neg-status`. */
  | {
      readonly cloud: "gcp";
      readonly type: "negs";
      readonly negs: readonly { readonly name: string; readonly zone: string; readonly label: string }[];
    }
  /** Backend services named by an Ingress's or a Gateway's annotations, or a Service's. */
  | {
      readonly cloud: "gcp";
      readonly type: "backend-services";
      readonly names: readonly string[];
      readonly regional: boolean;
    };

/** A target's state, the same words for every cloud. */
export type CloudTargetState = "healthy" | "unhealthy" | "initial" | "draining" | "unused" | "unavailable" | "unknown";

export interface CloudTarget {
  /** An instance id, an IP address, or an instance name (GCP). Instance ids never leave the cluster frame. */
  readonly id: string;
  readonly ip?: string;
  /** A GCP instance's name, which on GKE is the node's name. */
  readonly instanceName?: string;
  readonly port?: number;
  readonly state: CloudTargetState;
  /** The cloud's own reason code or state: `Target.Timeout`, `UNHEALTHY`, `Instance`. */
  readonly reason?: string;
  readonly description?: string;
}

export interface CloudTargetGroup {
  /** What it serves, for people: "port 80", "TCP 443", "NEG us-central1-a". */
  readonly label: string;
  readonly targetType?: "instance" | "ip";
  readonly healthCheck?: string;
  readonly targets: readonly CloudTarget[];
  /** Targets beyond the ones kept. */
  readonly more?: number;
}

export interface CloudLoadBalancer {
  readonly name: string;
  /** "network", "application", "classic", "backend service". */
  readonly type: string;
  readonly scheme?: string;
  /** `active`, `provisioning`, `active_impaired`, `failed`. */
  readonly state?: string;
  readonly stateReason?: string;
  readonly listeners?: readonly string[];
}

export interface CloudLbResult {
  readonly cloud: "aws" | "gcp";
  readonly loadBalancers: readonly CloudLoadBalancer[];
  readonly groups: readonly CloudTargetGroup[];
  /** What was not read, and why: the calls' budget, a permission, an object not found. */
  readonly notes: readonly string[];
  readonly readAt: number;
}

export type CloudLbState =
  | { readonly state: "none"; readonly message: string }
  | { readonly state: "unavailable"; readonly unavailable: CloudUnavailable }
  | { readonly state: "ready"; readonly result: CloudLbResult };

/** One object of the background sweep: the generic signals marked it suspicious. */
export interface SweepItem {
  readonly uid: string;
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly refs: readonly CloudLbRef[];
}

export interface SweepReport {
  readonly readAt: number;
  /** By the object's uid. */
  readonly results: Readonly<Record<string, CloudLbState>>;
}

export const refKey = (ref: CloudLbRef): string => JSON.stringify(ref);
