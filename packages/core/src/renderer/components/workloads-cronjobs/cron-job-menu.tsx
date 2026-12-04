/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { suspendChange } from "../../../features/change-records/renderer/requests";
import runChangeInjectable from "../../../features/change-records/renderer/run-change.injectable";
import { MenuItem } from "../menu";
import openCronJobTriggerDialogInjectable from "./trigger-dialog/open.injectable";

import type { CronJob } from "@freelensapp/kube-object";

import type { RunChange } from "../../../features/change-records/renderer/run-change.injectable";
import type { KubeObjectMenuProps } from "../kube-object-menu";
import type { OpenCronJobTriggerDialog } from "./trigger-dialog/open.injectable";

export interface CronJobMenuProps extends KubeObjectMenuProps<CronJob> {}

interface Dependencies {
  runChange: () => RunChange;
  openCronJobTriggerDialog: OpenCronJobTriggerDialog;
}

const NonInjectedCronJobMenu = ({
  object,
  toolbar,
  openCronJobTriggerDialog,
  runChange,
}: Dependencies & CronJobMenuProps) => (
  <>
    <MenuItem onClick={() => openCronJobTriggerDialog(object)}>
      <Icon material="play_circle_filled" tooltip="Trigger" interactive={toolbar} />
      <span className="title">Trigger</span>
    </MenuItem>

    {object.isSuspend() ? (
      <MenuItem
        onClick={() =>
          void runChange()(suspendChange(object, false), {
            confirm: {
              labelOk: `Resume`,
              message: (
                <p>
                  {"Resume CronJob "}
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
                  {"Suspend CronJob "}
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

export const CronJobMenu = withInjectables<Dependencies, CronJobMenuProps>(NonInjectedCronJobMenu, {
  getProps: (di, props) => ({
    ...props,
    runChange: () => di.inject(runChangeInjectable),
    openCronJobTriggerDialog: di.inject(openCronJobTriggerDialogInjectable),
  }),
});
