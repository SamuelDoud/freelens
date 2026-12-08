/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { withInjectables } from "@ogre-tools/injectable-react";
import { entitySettingInjectionToken } from "../../../renderer/components/entity-settings/token";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { RemoteHostSetting } from "./remote-host-setting";

import type { EntitySettingViewProps } from "../../../renderer/components/entity-settings/extension-registrator.injectable";
import type { GetClusterById } from "../../cluster/storage/common/get-by-id.injectable";

interface Dependencies {
  getClusterById: GetClusterById;
}

function NonInjectedRemoteHostKubernetesClusterSettings({
  entity,
  getClusterById,
}: EntitySettingViewProps & Dependencies) {
  const cluster = getClusterById(entity.getId());

  if (!cluster) {
    return null;
  }

  return (
    <section>
      <RemoteHostSetting cluster={cluster} />
    </section>
  );
}

const RemoteHostKubernetesClusterSettings = withInjectables<Dependencies, EntitySettingViewProps>(
  NonInjectedRemoteHostKubernetesClusterSettings,
  {
    getProps: (di, props) => ({
      ...props,
      getClusterById: di.inject(getClusterByIdInjectable),
    }),
  },
);

const remoteHostKubernetesClusterEntitySettingsInjectable = getInjectable({
  id: "remote-host-kubernetes-cluster-entity-settings",
  instantiate: () => ({
    apiVersions: new Set(["entity.k8slens.dev/v1alpha1"]),
    kind: "KubernetesCluster",
    title: "Remote host",
    group: "Settings",
    id: "remote-host",
    orderNumber: 12,
    components: {
      View: RemoteHostKubernetesClusterSettings,
    },
  }),
  injectionToken: entitySettingInjectionToken,
});

export default remoteHostKubernetesClusterEntitySettingsInjectable;
