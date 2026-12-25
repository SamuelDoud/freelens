/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannel } from "@freelensapp/messaging";

import type { KubeJsonApiData } from "@freelensapp/kube-object";
import type { Result } from "@freelensapp/utilities";

export interface GetHelmReleaseArgs {
  clusterId: string;
  releaseName: string;
  namespace: string;
}

export interface HelmReleaseInfo {
  first_deployed: string;
  last_deployed: string;
  deleted: string;
  description: string;
  status: string;
  notes: string;
}

export interface HelmReleaseDataWithResources extends HelmReleaseData {
  resources: KubeJsonApiData[];

  /**
   * The release as the list of releases shows it, so that its details need no list.
   */
  listed: ListedHelmRelease;
}

export interface HelmReleaseData {
  name: string;
  info: HelmReleaseInfo;
  config: Record<string, unknown>;
  manifest: string;
  version: number;
  namespace: string;
}

export type GetHelmReleaseResponse = Result<HelmReleaseDataWithResources, string>;

export const getHelmReleaseChannel = getRequestChannel<GetHelmReleaseArgs, GetHelmReleaseResponse>("get-helm-release");

export interface ListedHelmRelease {
  name: string;
  namespace: string;
  revision: string;
  updated: string;
  status: string;
  chart: string;
  app_version: string;

  /**
   * The version of the Secret or ConfigMap the release was read from.
   */
  resourceVersion?: string;

  /**
   * The namespace of that Secret or ConfigMap. It is not `namespace` when the release is stored apart from its
   * resources, as Flux does with a target namespace, or when the object was copied to another namespace.
   */
  storageNamespace?: string;
}

export interface ListHelmReleasesArgs {
  namespace?: string;

  /**
   * Only the release of this name, in `namespace`.
   */
  name?: string;
  clusterId: string;
}

export type ListHelmReleasesResponse = Result<ListedHelmRelease[], string>;

export const listHelmReleasesChannel = getRequestChannel<ListHelmReleasesArgs, ListHelmReleasesResponse>(
  "list-helm-releases",
);
