/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { withInjectables } from "@ogre-tools/injectable-react";
import { entitySettingInjectionToken } from "../../../renderer/components/entity-settings/token";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { getClusterCloudStatusChannel, listAwsProfilesChannel, retryClusterCloudChannel } from "../common/state";
import { ClusterCloudSetting } from "./cluster-cloud-setting";

import type { EntitySettingViewProps } from "../../../renderer/components/entity-settings/extension-registrator.injectable";
import type { GetClusterById } from "../../cluster/storage/common/get-by-id.injectable";
import type { ClusterCloudSettingProps } from "./cluster-cloud-setting";

interface Dependencies {
  getClusterById: GetClusterById;
  requestStatus: ClusterCloudSettingProps["requestStatus"];
  retry: ClusterCloudSettingProps["retry"];
  listAwsProfiles: ClusterCloudSettingProps["listAwsProfiles"];
}

function NonInjectedClusterCloudSettings({
  entity,
  getClusterById,
  requestStatus,
  retry,
  listAwsProfiles,
}: EntitySettingViewProps & Dependencies) {
  const cluster = getClusterById(entity.getId());

  if (!cluster) {
    return null;
  }

  return (
    <section>
      <ClusterCloudSetting
        cluster={cluster}
        requestStatus={requestStatus}
        retry={retry}
        listAwsProfiles={listAwsProfiles}
      />
    </section>
  );
}

const ClusterCloudSettings = withInjectables<Dependencies, EntitySettingViewProps>(NonInjectedClusterCloudSettings, {
  getProps: (di, props) => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);

    return {
      ...props,
      getClusterById: di.inject(getClusterByIdInjectable),
      requestStatus: (clusterId) => requestFromChannel(getClusterCloudStatusChannel, clusterId),
      retry: (clusterId) => requestFromChannel(retryClusterCloudChannel, clusterId),
      listAwsProfiles: () => requestFromChannel(listAwsProfilesChannel),
    };
  },
});

const clusterCloudSettingsInjectable = getInjectable({
  id: "cloud-kubernetes-cluster-entity-settings",
  instantiate: () => ({
    apiVersions: new Set(["entity.k8slens.dev/v1alpha1"]),
    kind: "KubernetesCluster",
    title: "Cloud",
    group: "Settings",
    id: "cloud",
    orderNumber: 45,
    components: {
      View: ClusterCloudSettings,
    },
  }),
  injectionToken: entitySettingInjectionToken,
});

export default clusterCloudSettingsInjectable;
