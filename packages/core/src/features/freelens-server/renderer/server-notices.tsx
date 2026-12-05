/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { reaction, runInAction } from "mobx";

import type { ShowNotification } from "@freelensapp/notifications";

import type { Cluster } from "../../../common/cluster/cluster";
import type { FreelensServerMode } from "../common/marker";

export interface ServerNoticeDependencies {
  readonly cluster: Cluster;
  showInfoNotification: ShowNotification;
  showErrorNotification: ShowNotification;
}

/**
 * Tells the user of a cluster frame about the cluster's Freelens server: once, that the cluster has
 * one and how to use it; and whenever the cluster falls back from it to the API server, or returns.
 * Returns what stops it.
 */
export const watchServerNotices = ({
  cluster,
  showInfoNotification,
  showErrorNotification,
}: ServerNoticeDependencies) => {
  let lastMode: FreelensServerMode | undefined;
  let closeFallbackNotice: (() => void) | undefined;

  return reaction(
    () => cluster.freelensServer.get(),
    (status) => {
      const previous = lastMode;

      lastMode = status?.mode;

      if (!status) {
        return;
      }

      if (cluster.preferences.useFreelensServer === undefined && !cluster.preferences.freelensServerNoticeShown) {
        runInAction(() => {
          cluster.preferences.freelensServerNoticeShown = true;
        });

        const close = showInfoNotification(
          <div className="flex flex-col gap-2" data-testid="freelens-server-notice">
            <b>This cluster has a Freelens server</b>
            <p>
              Freelens can reach the cluster through it, signed in as you, with shared pod lists and a longer timeline
              history. You can change this any time in the cluster's settings, under Freelens server.
            </p>
            <div className="flex gap-2">
              <Button
                primary
                label="Use the Freelens server"
                onClick={() => {
                  runInAction(() => {
                    cluster.preferences.useFreelensServer = true;
                  });
                  close();
                }}
              />
              <Button outlined label="Not now" onClick={() => close()} />
            </div>
          </div>,
          { id: `freelens-server-notice-${cluster.id}`, timeout: 0 },
        );

        return;
      }

      if (status.mode === "fallback" && previous !== "fallback") {
        closeFallbackNotice = showErrorNotification(
          `${status.message ?? "The Freelens server failed."} Freelens connected directly to the cluster and tries the server again later, less often while it keeps failing. Commands running in this cluster's terminals and its port forwards were ended by the switch.`,
          { id: `freelens-server-fallback-${cluster.id}` },
        );
      } else if (status.mode === "server" && previous === "fallback") {
        closeFallbackNotice?.();
        closeFallbackNotice = undefined;
        showInfoNotification("The Freelens server answers again: the cluster is connected through it.", {
          id: `freelens-server-back-${cluster.id}`,
        });
      }
    },
    { fireImmediately: true },
  );
};
