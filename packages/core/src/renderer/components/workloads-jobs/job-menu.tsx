/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { suspendChange } from "../../../features/change-records/renderer/requests";
import runChangeInjectable from "../../../features/change-records/renderer/run-change.injectable";
import createWorkloadLogsTabInjectable from "../dock/logs/create-workload-logs-tab.injectable";
import { MenuItem } from "../menu";

import type { Job } from "@freelensapp/kube-object";

import type { RunChange } from "../../../features/change-records/renderer/run-change.injectable";
import type { KubeObjectMenuProps } from "../kube-object-menu";

export interface JobMenuProps extends KubeObjectMenuProps<Job> {}

interface Dependencies {
  runChange: () => RunChange;
  createWorkloadLogsTab: ReturnType<typeof createWorkloadLogsTabInjectable.instantiate>;
}

const NonInjectedJobMenu = ({ object, toolbar, createWorkloadLogsTab, runChange }: Dependencies & JobMenuProps) => (
  <>
    <MenuItem onClick={() => createWorkloadLogsTab({ workload: object })}>
      <Icon material="subject" tooltip={`${object.kind} Logs`} interactive={toolbar} />
      <span className="title">Logs</span>
    </MenuItem>
    {object.isSuspend() ? (
      <MenuItem
        onClick={() =>
          void runChange()(suspendChange(object, false), {
            confirm: {
              labelOk: `Resume`,
              message: (
                <p>
                  {"Resume Job "}
                  <b>{object.getName()}</b>?
                </p>
              ),
            },
          })
        }
      >
        <Icon material="play_circle_outline" tooltip="Resume" interactive={toolbar} />
        <span className="title">Resume</span>
      </MenuItem>
    ) : (
      <MenuItem
        onClick={() =>
          void runChange()(suspendChange(object, true), {
            confirm: {
              labelOk: `Suspend`,
              message: (
                <p>
                  {"Suspend Job "}
                  <b>{object.getName()}</b>?
                </p>
              ),
            },
          })
        }
      >
        <Icon material="pause_circle_filled" tooltip="Suspend" interactive={toolbar} />
        <span className="title">Suspend</span>
      </MenuItem>
    )}
  </>
);

export const JobMenu = withInjectables<Dependencies, JobMenuProps>(NonInjectedJobMenu, {
  getProps: (di, props) => ({
    ...props,
    runChange: () => di.inject(runChangeInjectable),
    createWorkloadLogsTab: di.inject(createWorkloadLogsTabInjectable),
  }),
});
