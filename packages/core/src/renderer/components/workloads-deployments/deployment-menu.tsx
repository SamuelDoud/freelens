/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { restartChange } from "../../../features/change-records/renderer/requests";
import runChangeInjectable from "../../../features/change-records/renderer/run-change.injectable";
import createWorkloadLogsTabInjectable from "../dock/logs/create-workload-logs-tab.injectable";
import { MenuItem } from "../menu";
import openDeploymentScaleDialogInjectable from "./scale/open.injectable";

import type { Deployment } from "@freelensapp/kube-object";

import type { RunChange } from "../../../features/change-records/renderer/run-change.injectable";
import type { KubeObjectMenuProps } from "../kube-object-menu";
import type { OpenDeploymentScaleDialog } from "./scale/open.injectable";

export interface DeploymentMenuProps extends KubeObjectMenuProps<Deployment> {}

interface Dependencies {
  runChange: () => RunChange;
  openDeploymentScaleDialog: OpenDeploymentScaleDialog;
  createWorkloadLogsTab: ReturnType<typeof createWorkloadLogsTabInjectable.instantiate>;
}

const NonInjectedDeploymentMenu = ({
  object,
  openDeploymentScaleDialog,
  toolbar,
  createWorkloadLogsTab,
  runChange,
}: Dependencies & DeploymentMenuProps) => (
  <>
    <MenuItem onClick={() => createWorkloadLogsTab({ workload: object })}>
      <Icon material="subject" tooltip={`${object.kind} Logs`} interactive={toolbar} />
      <span className="title">Logs</span>
    </MenuItem>
    <MenuItem onClick={() => openDeploymentScaleDialog(object)}>
      <Icon material="open_with" tooltip="Scale" interactive={toolbar} />
      <span className="title">Scale</span>
    </MenuItem>
    <MenuItem
      onClick={() =>
        void runChange()(restartChange(object, Date.now()), {
          confirm: {
            labelOk: "Restart",
            message: (
              <p>
                {"Are you sure you want to restart deployment "}
                <b>{object.getName()}</b>?
              </p>
            ),
          },
        })
      }
    >
      <Icon material="autorenew" tooltip="Restart" interactive={toolbar} />
      <span className="title">Restart</span>
    </MenuItem>
  </>
);

export const DeploymentMenu = withInjectables<Dependencies, DeploymentMenuProps>(NonInjectedDeploymentMenu, {
  getProps: (di, props) => ({
    ...props,
    runChange: () => di.inject(runChangeInjectable),
    openDeploymentScaleDialog: di.inject(openDeploymentScaleDialogInjectable),
    createWorkloadLogsTab: di.inject(createWorkloadLogsTabInjectable),
  }),
});
