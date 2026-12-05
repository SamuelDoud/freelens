/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import React from "react";
import navigateToEntitySettingsInjectable from "../../../common/front-end-routing/routes/entity-settings/navigate-to-entity-settings.injectable";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";

import type { Cluster } from "../../../common/cluster/cluster";
import type { NavigateToEntitySettings } from "../../../common/front-end-routing/routes/entity-settings/navigate-to-entity-settings.injectable";

interface Dependencies {
  cluster: Cluster | undefined;
  navigateToEntitySettings: NavigateToEntitySettings;
}

/** Whether the cluster hides every namespaced kind because the user may not list namespaces and named none. */
export const namespacesAreUnknown = (cluster: Cluster | undefined) =>
  cluster !== undefined &&
  cluster.namespaceListForbidden.get() &&
  cluster.allowedNamespaces.length === 0 &&
  cluster.accessibleNamespaces.length === 0;

const NonInjectedNamespacesForbiddenNotice = observer(({ cluster, navigateToEntitySettings }: Dependencies) =>
  cluster && namespacesAreUnknown(cluster) ? (
    <div className="flex flex-col gap-2 items-start" data-testid="namespaces-forbidden-notice">
      <b>You may not list namespaces in this cluster</b>
      <p>Name the namespaces you can use, and Freelens shows what you may see in them.</p>
      <Button
        active
        outlined
        label="Name the namespaces"
        data-testid="namespaces-forbidden-notice-button"
        onClick={() => navigateToEntitySettings(cluster.id, "namespaces")}
      />
    </div>
  ) : null,
);

export const NamespacesForbiddenNotice = withInjectables<Dependencies>(NonInjectedNamespacesForbiddenNotice, {
  getProps: (di) => ({
    cluster: di.inject(hostedClusterInjectable),
    navigateToEntitySettings: di.inject(navigateToEntitySettingsInjectable),
  }),
});
