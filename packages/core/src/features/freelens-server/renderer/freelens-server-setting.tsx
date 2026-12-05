/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observer } from "mobx-react";
import { Checkbox } from "../../../renderer/components/checkbox";
import { SubTitle } from "../../../renderer/components/layout/sub-title";

import type { Cluster } from "../../../common/cluster/cluster";
import type { FreelensServerStatus } from "../common/marker";

const featureNames: Record<string, string> = {
  rows: "shared pod lists",
  timeline: "timeline history",
  "client-certificates": "client certificate sign-in",
};

/** What the cluster does now, in a sentence. */
export const describeServerStatus = (status: FreelensServerStatus, chosen: boolean): string => {
  switch (status.mode) {
    case "server":
      return "Connected through the Freelens server.";
    case "fallback":
      return `${status.message ?? "The Freelens server failed."} Connected directly; the server is tried again later, less often while it keeps failing. Commands running in this cluster's terminals and its port forwards were ended by the switch.`;
    default:
      return (
        status.message ?? (chosen ? "Connecting directly until the cluster connects again." : "Connected directly.")
      );
  }
};

export interface FreelensServerSettingProps {
  cluster: Cluster;
}

export const FreelensServerSetting = observer(({ cluster }: FreelensServerSettingProps) => {
  const status = cluster.freelensServer.get();
  const chosen = cluster.preferences.useFreelensServer === true;
  const features = status?.features.map((feature) => featureNames[feature] ?? feature).join(", ");

  return (
    <>
      <SubTitle title="Freelens server" id="freelens-server" />
      <div data-testid="use-freelens-server">
        <Checkbox
          label="Use the Freelens server"
          value={chosen}
          disabled={!status && !chosen}
          onChange={(checked) => {
            cluster.preferences.useFreelensServer = checked;
          }}
        />
      </div>
      {status ? (
        <>
          <small className="hint">
            This cluster runs a Freelens server at {status.url}
            {status.version ? ` (version ${status.version})` : ""}
            {features ? `, with ${features}` : ""}. When it is on, Freelens, its terminals and the AI CLIs reach the
            cluster through the server, signed in as you, and nothing changes for anyone else. If the server stops
            answering, Freelens connects directly.
          </small>
          <div className="mt-2" data-testid="freelens-server-status">
            {describeServerStatus(status, chosen)}
          </div>
        </>
      ) : (
        <small className="hint">
          No Freelens server was found on this cluster when it last connected. A cluster admin installs one with the
          Helm chart of Freelens; it is then offered here.
        </small>
      )}
    </>
  );
});
