/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { entitySettingInjectionToken } from "../../../renderer/components/entity-settings/token";
import { SkillsPanel } from "./skills-panel";

import type { EntitySettingViewProps } from "../../../renderer/components/entity-settings/extension-registrator.injectable";

const ClusterSkillsSettings = ({ entity }: EntitySettingViewProps) => (
  <section>
    <SkillsPanel context={{ clusterId: entity.getId(), only: "cluster" }} clusterId={entity.getId()} />
  </section>
);

/** The cluster's own skills in its settings; "Generate skill" is on the cluster's Skills page, where it can survey. */
const clusterSkillsSettingsInjectable = getInjectable({
  id: "skills-kubernetes-cluster-entity-settings",
  instantiate: () => ({
    apiVersions: new Set(["entity.k8slens.dev/v1alpha1"]),
    kind: "KubernetesCluster",
    title: "Skills",
    group: "Settings",
    id: "skills",
    orderNumber: 50,
    components: {
      View: ClusterSkillsSettings,
    },
  }),
  injectionToken: entitySettingInjectionToken,
});

export default clusterSkillsSettingsInjectable;
