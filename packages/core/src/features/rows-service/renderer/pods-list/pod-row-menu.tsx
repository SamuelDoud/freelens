/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { podApiInjectable } from "@freelensapp/kube-api-specifics";
import { withInjectables } from "@ogre-tools/injectable-react";
import { useEffect, useRef, useState } from "react";
import { KubeObjectMenu } from "../../../../renderer/components/kube-object-menu";

import type { PodApi } from "@freelensapp/kube-api";
import type { Pod } from "@freelensapp/kube-object";

import type { MenuControls } from "../../../../renderer/components/menu";
import type { PodRowItem } from "./pod-row-item";

interface Dependencies {
  podApi: PodApi;
}

interface PodRowMenuProps {
  item: PodRowItem;
}

type Loaded = { item: PodRowItem; pod: Pod };

const openWhenReady = (controls: MenuControls) => controls.open();

/**
 * The per-row menu of the rows list. A row holds a few cells, not a `Pod`, so the
 * menu's button asks for the full Pod when it is pressed (one GET, cancelled when
 * the button is pressed again or the row goes) and then shows the same
 * `KubeObjectMenu` as the normal list, with the extensions' items. The pod is
 * kept for as long as the row is the same: any change of a row replaces it.
 */
const NonInjectedPodRowMenu = ({ item, podApi }: Dependencies & PodRowMenuProps) => {
  const [loaded, setLoaded] = useState<Loaded>();
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    request.current?.abort();
    setLoading(false);
  }, [item]);

  if (loaded && loaded.item === item) {
    return <KubeObjectMenu id={item.getId()} object={loaded.pod} onMenuReady={openWhenReady} />;
  }

  const load = async () => {
    if (request.current && loading) {
      request.current.abort();

      return;
    }

    const controller = new AbortController();

    request.current = controller;
    setLoading(true);

    try {
      const pod = await podApi.get({ name: item.getName(), namespace: item.getNs() }, undefined, {
        signal: controller.signal,
      });

      if (pod && !controller.signal.aborted) {
        setLoaded({ item, pod });
      }
    } catch {
      // A pod that is gone or a request that was cancelled leaves the button as it was.
    } finally {
      if (request.current === controller) {
        setLoading(false);
      }
    }
  };

  return (
    <Icon
      material="more_vert"
      interactive
      active={loading}
      tooltip={loading ? "Loading..." : undefined}
      data-testid={`pod-row-menu-for-${item.getId()}`}
      onClick={load}
    />
  );
};

export const PodRowMenu = withInjectables<Dependencies, PodRowMenuProps>(NonInjectedPodRowMenu, {
  getProps: (di, props) => ({
    ...props,
    podApi: di.inject(podApiInjectable),
  }),
});
