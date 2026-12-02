/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CheckSeverity } from "../finding";

export const customCheckApiVersion = "freelens.app/v1alpha1";
export const customCheckKind = "Check";

/** A kind of object, as a check names it: `kind`, and `apiVersion` when the kind alone is ambiguous. */
export interface ResourceRef {
  readonly kind: string;
  /** "v1", "apps/v1", "cert-manager.io/v1": only its group counts. */
  readonly apiVersion?: string;
}

/** Where a check comes from: built into Freelens, a file of the user, or a ConfigMap in the cluster. */
export type CheckSource =
  | { readonly type: "builtin" }
  | { readonly type: "local"; readonly file: string }
  | { readonly type: "cluster"; readonly namespace: string; readonly name: string };

/** A check as its YAML document declares it, once validated. */
export interface CustomCheckSpec {
  readonly name: string;
  readonly title: string;
  readonly severity: CheckSeverity;
  readonly remedy: string;
  readonly resources: readonly ResourceRef[];
  readonly related: readonly ResourceRef[];
  readonly match?: string;
  readonly problem?: string;
  readonly problems?: string;
  readonly message?: string;
  readonly messageExpression?: string;
}

/** The group of an apiVersion: "" for "v1", "apps" for "apps/v1". */
export const groupOf = (apiVersion: string): string => (apiVersion.includes("/") ? apiVersion.split("/")[0] : "");

export const describeRef = (ref: ResourceRef): string =>
  ref.apiVersion ? `${ref.kind} (${ref.apiVersion})` : ref.kind;

export const describeSource = (source: CheckSource): string => {
  switch (source.type) {
    case "builtin":
      return "Built into Freelens";
    case "local":
      return `Your file ${source.file}`;
    case "cluster":
      return `Shared in the cluster: ConfigMap ${source.namespace}/${source.name}`;
  }
};
