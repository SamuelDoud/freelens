/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { clusterFrameChildComponentInjectionToken } from "@freelensapp/react-application";
import { Redirect } from "@freelensapp/routing";
import { getInjectable } from "@ogre-tools/injectable";
import { withInjectables } from "@ogre-tools/injectable-react";
import { computed } from "mobx";
import { observer } from "mobx-react";
import React from "react";
import { AiChatRightPanel } from "../../../features/ai-chat/renderer/ai-chat-right-panel";
import multiViewDetailsRouteInjectable from "../../../features/multiview/common/multiview-details-route.injectable";
import { Dock } from "../../components/dock";
import { MainLayout } from "../../components/layout/main-layout";
import { Sidebar } from "../../components/layout/sidebar";
import currentPathInjectable from "../../routes/current-path.injectable";
import currentRouteInjectable from "../../routes/current-route.injectable";
import currentRouteComponentInjectable from "../../routes/current-route-component.injectable";
import styles from "./cluster-frame.module.css";
import startUrlInjectable from "./start-url.injectable";

import type { IComputedValue } from "mobx";

interface Dependencies {
  currentRouteComponent: IComputedValue<React.ElementType<any> | undefined>;
  startUrl: IComputedValue<string>;
  currentPath: IComputedValue<string>;
  /** Whether the frame shows only an object's details, beside the list of a Combined multiview */
  detailsOnly: IComputedValue<boolean>;
}

const NonInjectedClusterFrameLayout = observer((props: Dependencies) => {
  const Component = props.currentRouteComponent.get();
  const starting = props.startUrl.get();
  const current = props.currentPath.get();

  if (Component && props.detailsOnly.get()) {
    return (
      <div className={styles.detailsOnly}>
        <div className={styles.detailsContents}>
          <Component />
        </div>
        <Dock />
      </div>
    );
  }

  // The path keys the crash of the page, so that another page, or the same page for another path, renders again.
  return (
    <MainLayout sidebar={<Sidebar />} footer={<Dock />} rightPanel={<AiChatRightPanel />} resetKey={current}>
      {Component ? (
        <Component />
      ) : // NOTE: this check is to prevent an infinite loop
      starting !== current ? (
        <Redirect to={starting} />
      ) : (
        <div className={styles.centering}>
          <div className="error">
            An error has occurred. No route can be found matching the current route, which is also the starting route.
          </div>
        </div>
      )}
    </MainLayout>
  );
});

const ClusterFrameLayout = withInjectables<Dependencies>(NonInjectedClusterFrameLayout, {
  getProps: (di, props) => ({
    ...props,
    currentRouteComponent: di.inject(currentRouteComponentInjectable),
    startUrl: di.inject(startUrlInjectable),
    currentPath: di.inject(currentPathInjectable),
    detailsOnly: (() => {
      const currentRoute = di.inject(currentRouteInjectable);
      const detailsRoute = di.inject(multiViewDetailsRouteInjectable);

      return computed(() => currentRoute.get() === detailsRoute);
    })(),
  }),
});

const clusterFrameLayoutChildComponentInjectable = getInjectable({
  id: "cluster-frame-layout-child-component",

  instantiate: () => ({
    id: "cluster-frame-layout",
    shouldRender: computed(() => true),
    Component: ClusterFrameLayout,
  }),

  injectionToken: clusterFrameChildComponentInjectionToken,
});

export default clusterFrameLayoutChildComponentInjectable;
