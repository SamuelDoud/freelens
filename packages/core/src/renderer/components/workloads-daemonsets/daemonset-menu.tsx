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

import type { DaemonSet } from "@freelensapp/kube-object";

import type { RunChange } from "../../../features/change-records/renderer/run-change.injectable";
import type { KubeObjectMenuProps } from "../kube-object-menu";

export interface DaemonSetMenuProps extends KubeObjectMenuProps<DaemonSet> {}

interface Dependencies {
  runChange: () => RunChange;
  createWorkloadLogsTab: ReturnType<typeof createWorkloadLogsTabInjectable.instantiate>;
}

const NonInjectedDaemonSetMenu = ({
  object,
  toolbar,
  createWorkloadLogsTab,
  runChange,
}: Dependencies & DaemonSetMenuProps) => (
  <>
    <MenuItem onClick={() => createWorkloadLogsTab({ workload: object })}>
      <Icon material="subject" tooltip={`${object.kind} Logs`} interactive={toolbar} />
      <span className="title">Logs</span>
    </MenuItem>
    <MenuItem
      onClick={() =>
        void runChange()(restartChange(object, Date.now()), {
          confirm: {
            labelOk: "Restart",
            message: (
              <p>
                {"Are you sure you want to restart DaemonSet "}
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

export const DaemonSetMenu = withInjectables<Dependencies, DaemonSetMenuProps>(NonInjectedDaemonSetMenu, {
  getProps: (di, props) => ({
    ...props,
    runChange: () => di.inject(runChangeInjectable),
    createWorkloadLogsTab: di.inject(createWorkloadLogsTabInjectable),
  }),
});
