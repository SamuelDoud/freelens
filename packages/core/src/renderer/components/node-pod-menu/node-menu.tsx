/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { Node } from "@freelensapp/kube-object";
import { withInjectables } from "@ogre-tools/injectable-react";
import React from "react";
import drainNodeInjectable, { type DrainNode } from "../../../features/change-records/renderer/drain-node.injectable";
import { cordonChange } from "../../../features/change-records/renderer/requests";
import runChangeInjectable, { type RunChange } from "../../../features/change-records/renderer/run-change.injectable";
import createTerminalTabInjectable from "../dock/terminal/create-terminal-tab.injectable";
import hideDetailsInjectable, { type HideDetails } from "../kube-detail-params/hide-details.injectable";
import { MenuItem } from "../menu";

import type { DockTabCreateSpecific } from "../dock/dock/store";

export interface NodeMenuProps {
  object: any;
  toolbar: boolean;
}

interface Dependencies {
  createTerminalTab: (tabParams: DockTabCreateSpecific) => void;
  runChange: () => RunChange;
  drainNode: () => DrainNode;
  hideDetails: HideDetails;
}

const NonInjectedNodeMenu: React.FC<NodeMenuProps & Dependencies> = (props) => {
  const { object, toolbar, createTerminalTab, runChange, drainNode, hideDetails } = props;

  if (!object) return null;
  let node: Node;

  try {
    node = new Node(object);
  } catch (ex) {
    return null;
  }

  const nodeName = node.getName();

  const shell = () => {
    createTerminalTab({
      title: `Node: ${nodeName}`,
      node: nodeName,
    });
    hideDetails();
  };

  // Through the change pipeline rather than kubectl in a terminal, so that a lock on the node is
  // asked about, the change tried in a dry run, and recorded.
  const cordon = () => {
    void runChange()(cordonChange(node, false)).then(hideDetails);
  };

  const unCordon = () => {
    void runChange()(cordonChange(node, true)).then(hideDetails);
  };

  const drain = () => {
    void drainNode()(node, {
      labelOk: "Drain Node",
      message: (
        <p>
          {"Are you sure you want to drain "}
          <b>{nodeName}</b>?
        </p>
      ),
    }).then(hideDetails);
  };

  return (
    <>
      <MenuItem onClick={shell}>
        <Icon svg="ssh" interactive={toolbar} tooltip={toolbar && "Node shell"} />
        <span className="title">Shell</span>
      </MenuItem>
      {node.isUnschedulable() ? (
        <MenuItem onClick={unCordon}>
          <Icon material="play_circle_filled" tooltip={toolbar && "Uncordon"} interactive={toolbar} />
          <span className="title">Uncordon</span>
        </MenuItem>
      ) : (
        <MenuItem onClick={cordon}>
          <Icon material="pause_circle_filled" tooltip={toolbar && "Cordon"} interactive={toolbar} />
          <span className="title">Cordon</span>
        </MenuItem>
      )}
      <MenuItem onClick={drain}>
        <Icon material="delete_sweep" tooltip={toolbar && "Drain"} interactive={toolbar} />
        <span className="title">Drain</span>
      </MenuItem>
    </>
  );
};

export const NodeMenu = withInjectables<Dependencies, NodeMenuProps>(NonInjectedNodeMenu, {
  getProps: (di, props) => ({
    ...props,
    createTerminalTab: di.inject(createTerminalTabInjectable),
    runChange: () => di.inject(runChangeInjectable),
    drainNode: () => di.inject(drainNodeInjectable),
    hideDetails: di.inject(hideDetailsInjectable),
  }),
});
