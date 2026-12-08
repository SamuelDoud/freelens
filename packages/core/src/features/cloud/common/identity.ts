/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * The cluster as the cloud knows it, proven to be the kubeconfig's: the same shape as the
 * `CloudIdentity` of the control-plane providers.
 */
export interface CloudIdentity {
  readonly endpoint: string;
  readonly region?: string;
  readonly location?: string;
  readonly clusterName?: string;
  readonly account?: string;
  readonly project?: string;
  /** The cloud cluster's own status fields for a page's header: platform version, release channel… */
  readonly status?: Readonly<Record<string, string>>;
}
