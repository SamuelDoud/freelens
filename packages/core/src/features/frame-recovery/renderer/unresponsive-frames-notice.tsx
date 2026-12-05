/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { reloadFrameChannel } from "../common/channels";
import unresponsiveFramesInjectable from "./unresponsive-frames.injectable";
import styles from "./unresponsive-frames-notice.module.scss";

import type { SendMessageToChannel } from "@freelensapp/messaging";

import type { GetClusterById } from "../../cluster/storage/common/get-by-id.injectable";
import type { UnresponsiveFrames } from "./unresponsive-frames.injectable";

interface Dependencies {
  unresponsiveFrames: UnresponsiveFrames;
  getClusterById: GetClusterById;
  send: SendMessageToChannel;
}

export interface UnresponsiveFramesNoticeProps {
  /** The clusters whose views are on this page */
  clusterIds: readonly string[];
}

/**
 * Says that a cluster view has stopped answering, and offers to reload it. It never reloads on its
 * own: a long task, or a breakpoint in the developer tools, must not be ended without a click.
 */
const NonInjectedUnresponsiveFramesNotice = observer(
  ({ clusterIds, unresponsiveFrames, getClusterById, send }: UnresponsiveFramesNoticeProps & Dependencies) => {
    const shown = clusterIds.filter(
      (clusterId) =>
        unresponsiveFrames.since.has(clusterId) &&
        !unresponsiveFrames.dismissed.has(`${clusterId}:${unresponsiveFrames.since.get(clusterId)}`),
    );

    if (shown.length === 0) {
      return null;
    }

    return (
      <div className={styles.notices} data-testid="unresponsive-frames-notice">
        {shown.map((clusterId) => (
          <div key={clusterId} className={styles.notice} role="alert">
            <span>
              {`The view of ${getClusterById(clusterId)?.name.get() ?? "this cluster"} has not responded for over 30 s.`}
            </span>
            <button
              type="button"
              className={styles.action}
              data-testid={`unresponsive-reload-${clusterId}`}
              onClick={() => send(reloadFrameChannel, { clusterId })}
            >
              Reload view
            </button>
            <button
              type="button"
              className={styles.action}
              data-testid={`unresponsive-wait-${clusterId}`}
              onClick={() =>
                runInAction(() =>
                  unresponsiveFrames.dismissed.add(`${clusterId}:${unresponsiveFrames.since.get(clusterId)}`),
                )
              }
            >
              Keep waiting
            </button>
          </div>
        ))}
      </div>
    );
  },
);

export const UnresponsiveFramesNotice = withInjectables<Dependencies, UnresponsiveFramesNoticeProps>(
  NonInjectedUnresponsiveFramesNotice,
  {
    getProps: (di, props) => ({
      ...props,
      unresponsiveFrames: di.inject(unresponsiveFramesInjectable),
      getClusterById: di.inject(getClusterByIdInjectable),
      send: di.inject(sendMessageToChannelInjectionToken),
    }),
  },
);
