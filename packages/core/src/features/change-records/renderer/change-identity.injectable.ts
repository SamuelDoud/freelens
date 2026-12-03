/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { getChangeHostChannel, getKubeconfigUserChannel } from "../common/channels";
import changeKubeAccessInjectable from "./kube-access.injectable";

import type { ChangeActor } from "../common/change-record";
import type { KubeAccess } from "./kube-access";

/** Who the API server says the user is: SelfSubjectReview, GA since Kubernetes 1.28, beta before. */
export const reviewSelf = async (kube: KubeAccess): Promise<ChangeActor | undefined> => {
  for (const version of ["v1", "v1beta1"]) {
    try {
      const review = await kube({
        method: "POST",
        path: `/apis/authentication.k8s.io/${version}/selfsubjectreviews`,
        body: { apiVersion: `authentication.k8s.io/${version}`, kind: "SelfSubjectReview" },
      });
      const user = review?.status?.userInfo;

      if (typeof user?.username === "string" && user.username) {
        return {
          username: user.username,
          groups: Array.isArray(user.groups) ? user.groups : undefined,
          source: "api-server",
        };
      }
    } catch {
      // Not served in this version, or not allowed: try the next, then the kubeconfig.
    }
  }

  return undefined;
};

export interface ChangeIdentity {
  /** Who changes are made as, asked once per cluster connection. */
  readonly actor: () => Promise<ChangeActor>;
  /** The name of this computer. */
  readonly host: () => Promise<string>;
}

const changeIdentityInjectable = getInjectable({
  id: "change-identity",
  instantiate: (di): ChangeIdentity => {
    const kube = di.inject(changeKubeAccessInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const clusterId = di.inject(hostedClusterIdInjectable);
    let actor: Promise<ChangeActor> | undefined;
    let host: Promise<string> | undefined;

    const lookUp = async (): Promise<ChangeActor> => {
      const reviewed = await reviewSelf(kube);

      if (reviewed) {
        return reviewed;
      }

      const user = clusterId
        ? await requestFromChannel(getKubeconfigUserChannel, { clusterId }).catch(() => undefined)
        : undefined;

      return { username: user ?? "unknown", source: "kubeconfig" };
    };

    return {
      actor: () => {
        actor ??= lookUp().catch((error) => {
          actor = undefined;
          throw error;
        });

        return actor;
      },
      host: () => {
        host ??= requestFromChannel(getChangeHostChannel).catch(() => "unknown host");

        return host;
      },
    };
  },
});

export default changeIdentityInjectable;
