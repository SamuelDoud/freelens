/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { withInjectables } from "@ogre-tools/injectable-react";
import { entitySettingInjectionToken } from "../../../renderer/components/entity-settings/token";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { FreelensServerSetting } from "./freelens-server-setting";

import type { EntitySettingViewProps } from "../../../renderer/components/entity-settings/extension-registrator.injectable";
import type { GetClusterById } from "../../cluster/storage/common/get-by-id.injectable";

interface Dependencies {
  getClusterById: GetClusterById;
}

function NonInjectedFreelensServerSettings({ entity, getClusterById }: EntitySettingViewProps & Dependencies) {
  const cluster = getClusterById(entity.getId());

  if (!cluster) {
    return null;
  }

  return (
    <section>
      <FreelensServerSetting cluster={cluster} />
    </section>
  );
}

const FreelensServerSettings = withInjectables<Dependencies, EntitySettingViewProps>(
  NonInjectedFreelensServerSettings,
  {
    getProps: (di, props) => ({
      ...props,
      getClusterById: di.inject(getClusterByIdInjectable),
    }),
  },
);

const freelensServerSettingsInjectable = getInjectable({
  id: "freelens-server-kubernetes-cluster-entity-settings",
  instantiate: () => ({
    apiVersions: new Set(["entity.k8slens.dev/v1alpha1"]),
    kind: "KubernetesCluster",
    title: "Freelens server",
    group: "Settings",
    id: "freelens-server",
    orderNumber: 5,
    components: {
      View: FreelensServerSettings,
    },
  }),
  injectionToken: entitySettingInjectionToken,
});

export default freelensServerSettingsInjectable;
