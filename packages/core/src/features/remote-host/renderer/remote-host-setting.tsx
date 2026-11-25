/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { Input } from "../../../renderer/components/input";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import { defaultRemoteProxyPath, isValidRemoteHost } from "../common/remote-host";

import type { Cluster } from "../../../common/cluster/cluster";

export interface RemoteHostSettingProps {
  cluster: Cluster;
}

type Field = "remoteHost" | "remoteKubeconfig" | "remoteProxyPath";

/** One text field of the cluster's preferences, saved when it loses focus. */
const PreferenceField = observer(
  ({
    cluster,
    field,
    placeholder,
    isValid = () => true,
  }: {
    cluster: Cluster;
    field: Field;
    placeholder: string;
    isValid?: (value: string) => boolean;
  }) => {
    const saved = cluster.preferences[field] ?? "";
    const [value, setValue] = useState(saved);

    useEffect(() => setValue(saved), [saved]);

    const save = () => {
      const trimmed = value.trim();

      if (!trimmed) {
        cluster.preferences[field] = undefined;
      } else if (isValid(trimmed)) {
        cluster.preferences[field] = trimmed;
      }
    };

    return (
      <Input
        theme="round-black"
        value={value}
        onChange={setValue}
        onBlur={save}
        onSubmit={save}
        placeholder={placeholder}
        data-testid={`cluster-${field}-input`}
      />
    );
  },
);

export const RemoteHostSetting = observer(({ cluster }: RemoteHostSettingProps) => (
  <>
    <SubTitle title="Remote host" id="remote-host" />
    <PreferenceField cluster={cluster} field="remoteHost" placeholder="me@devvm" isValid={isValidRemoteHost} />
    <small className="hint">
      Runs this cluster&apos;s Kubernetes proxy on another computer over SSH and tunnels it here: that computer talks to
      the cluster, with its own kubeconfig and credentials. Use a host your SSH keys or ~/.ssh/config reach without a
      password prompt. Empty runs the proxy on this computer. Reconnect the cluster after changing it.
    </small>
    <SubTitle title="Kubeconfig on the remote host" />
    <PreferenceField cluster={cluster} field="remoteKubeconfig" placeholder={cluster.kubeConfigPath.get()} />
    <SubTitle title="Proxy binary on the remote host" />
    <PreferenceField cluster={cluster} field="remoteProxyPath" placeholder={defaultRemoteProxyPath} />
  </>
));
