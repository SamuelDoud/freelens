/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { computed, reaction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import clusterFrameHandlerInjectable from "../../../renderer/components/cluster-manager/cluster-frame-handler.injectable";
import { ClusterStatus } from "../../../renderer/components/cluster-manager/cluster-status";
import routePathParametersInjectable from "../../../renderer/routes/route-path-parameters.injectable";
import requestClusterActivationInjectable from "../../cluster/activation/renderer/request-activation.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { UnresponsiveFramesNotice } from "../../frame-recovery/renderer/unresponsive-frames-notice";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { isCombined, multiViewLayouts, paneRects } from "../common/multiview";
import { leftOut } from "../common/multiview-duplicates";
import multiViewRouteInjectable from "../common/multiview-route.injectable";
import navigateToMultiViewSettingsInjectable from "../common/navigate-to-multiview-settings.injectable";
import { CombinedView } from "./combined/combined-view";
import { DuplicatePrompts } from "./duplicates/duplicate-prompts";
import multiViewDuplicatesInjectable from "./duplicates/multiview-duplicates.injectable";
import styles from "./multiview-page.module.scss";
import pressedClusterFrameInjectable from "./pressed-cluster-frame.injectable";
import { startFramesInOrder } from "./start-frames-in-order";

import type { IComputedValue, IObservableValue } from "mobx";

import type { ClusterFrameHandler } from "../../../renderer/components/cluster-manager/cluster-frame-handler";
import type { RequestClusterActivation } from "../../cluster/activation/common/request-token";
import type { GetClusterById } from "../../cluster/storage/common/get-by-id.injectable";
import type { MultiView } from "../common/multiview";
import type { NavigateToMultiViewSettings } from "../common/navigate-to-multiview-settings.injectable";
import type { GetMultiViewDuplicates } from "./duplicates/multiview-duplicates.injectable";

interface Dependencies {
  multiview: IComputedValue<MultiView | undefined>;
  clusterFrames: ClusterFrameHandler;
  getClusterById: GetClusterById;
  requestClusterActivation: RequestClusterActivation;
  navigateToSettings: NavigateToMultiViewSettings;
  pressedClusterFrame: IObservableValue<string | undefined>;
  getDuplicates: GetMultiViewDuplicates;
}

/** The height of a pane's title bar, which the multiview draws over the gap above its frame */
const titleHeight = 26;

/** How long a pane's frame may take to load before the next one starts */
const frameStartTimeoutMs = 60_000;

/**
 * Several clusters at once. Each cluster's own frame shows in its pane, as it
 * does on its own page; the pane last clicked is the active one, which what
 * follows the visible cluster (menus, the AI chat) goes by.
 */
const NonInjectedMultiViewPage = observer(
  ({
    multiview,
    clusterFrames,
    getClusterById,
    requestClusterActivation,
    navigateToSettings,
    pressedClusterFrame,
    getDuplicates,
  }: Dependencies) => {
    const view = multiview.get();
    const [active, setActive] = useState<string>();
    const clusterIds = view?.clusterIds ?? [];
    const rects = paneRects(clusterIds.length, view?.layout ?? "columns");
    const key = `${view?.id}:${view?.layout}:${clusterIds.join(",")}`;
    const combined = view ? isCombined(view) : false;
    const duplicates = getDuplicates(clusterIds);
    const skipped = leftOut(duplicates);

    useEffect(() => {
      if (!view) {
        return undefined;
      }

      let cancelled = false;

      // A duplicate is not connected: the guard would refuse it, or disconnect the one it duplicates.
      void startFramesInOrder(
        clusterIds.filter((clusterId) => !skipped.has(clusterId)),
        { clusterFrames, getClusterById, requestClusterActivation },
        () => cancelled,
        frameStartTimeoutMs,
      );

      // A Combined view shows the frames itself, as it lists what they read.
      if (!combined) {
        clusterFrames.setVisibleClusters(
          clusterIds.map((clusterId, index) => ({ clusterId, rect: rects[index] })),
          titleHeight,
        );
        setActive(clusterIds[0]);
      }

      return () => {
        cancelled = true;

        if (!combined) {
          clusterFrames.clearVisibleCluster();
        }
      };
      // The key stands for the multiview, its layout and its clusters.
    }, [`${key}:${[...skipped].join(",")}`]);

    useEffect(() => {
      clusterFrames.setActivePane(active ?? null);
    }, [active, clusterFrames]);

    // A press in a pane's frame makes it the active pane.
    useEffect(
      () =>
        reaction(
          () => pressedClusterFrame.get(),
          (id) => id && clusterIds.includes(id) && setActive(id),
        ),
      [key],
    );

    if (!view) {
      return (
        <div className={styles.missing} data-testid="multiview-missing">
          This multiview no longer exists.
        </div>
      );
    }

    const layoutLabel = multiViewLayouts.find(({ id }) => id === view.layout)?.label;

    if (clusterIds.length === 0) {
      return (
        <div className={styles.empty} data-testid="multiview-empty">
          <Icon material="dashboard_customize" big />
          <h2>{`${view.name} has no clusters yet`}</h2>
          <p>
            Pick the clusters it shows in its settings, or use <b>Add to multiview</b> on a cluster's menu in the
            Catalog or the cluster bar.
          </p>
          <button
            type="button"
            className={styles.emptyAction}
            onClick={() => navigateToSettings(view.id)}
            data-testid="multiview-empty-choose"
          >
            Choose clusters
          </button>
        </div>
      );
    }

    if (combined) {
      return (
        <div className={styles.page} data-testid="multiview-page">
          <CombinedView
            key={view.id}
            view={view}
            duplicates={() => leftOut(getDuplicates(view.clusterIds))}
            banner={<DuplicatePrompts view={view} duplicates={duplicates} />}
          />
          <UnresponsiveFramesNotice clusterIds={clusterIds} />
          <span className={styles.combinedTools}>
            <span className={styles.viewName}>{`${view.name} · ${layoutLabel}`}</span>
            <Icon
              material="edit"
              small
              interactive
              tooltip="Edit this multiview"
              data-testid="multiview-edit"
              onClick={() => navigateToSettings(view.id)}
            />
          </span>
        </div>
      );
    }

    return (
      <div className={styles.page} data-testid="multiview-page">
        {clusterIds.map((clusterId, index) => {
          const cluster = getClusterById(clusterId);
          const rect = rects[index];
          const ready = cluster?.ready.get() && cluster.available.get() && clusterFrames.hasLoadedView(clusterId);

          return (
            <div
              key={clusterId}
              className={cssNames(styles.pane, { [styles.active]: active === clusterId })}
              style={{ left: `${rect.left}%`, top: `${rect.top}%`, width: `${rect.width}%`, height: `${rect.height}%` }}
              data-testid={`multiview-pane-${index}`}
            >
              <div
                className={styles.title}
                style={{ height: titleHeight }}
                onMouseDown={() => setActive(clusterId)}
                data-testid={`multiview-pane-title-${index}`}
              >
                <span className={styles.name}>{cluster?.name.get() ?? `Removed cluster ${clusterId}`}</span>
                {index === 0 && (
                  <span className={styles.tools}>
                    <span className={styles.viewName}>{`${view.name} · ${layoutLabel}`}</span>
                    <Icon
                      material="edit"
                      small
                      interactive
                      tooltip="Edit this multiview"
                      data-testid="multiview-edit"
                      onClick={() => navigateToSettings(view.id)}
                    />
                  </span>
                )}
              </div>
              {cluster && skipped.has(clusterId) ? (
                <DuplicatePrompts
                  view={view}
                  duplicates={{
                    inView: new Map([...duplicates.inView].filter(([id]) => id === clusterId)),
                    elsewhere: new Map([...duplicates.elsewhere].filter(([id]) => id === clusterId)),
                  }}
                />
              ) : (
                cluster &&
                !ready && (
                  <div className={styles.status}>
                    <ClusterStatus cluster={cluster} />
                  </div>
                )
              )}
            </div>
          );
        })}
        <UnresponsiveFramesNotice clusterIds={clusterIds} />
      </div>
    );
  },
);

export const MultiViewPage = withInjectables<Dependencies>(NonInjectedMultiViewPage, {
  getProps: (di) => {
    const pathParameters = di.inject(routePathParametersInjectable, di.inject(multiViewRouteInjectable));
    const state = di.inject(userPreferencesStateInjectable);

    return {
      multiview: computed(() => state.multiviews.find((view) => view.id === pathParameters.get().multiviewId)),
      clusterFrames: di.inject(clusterFrameHandlerInjectable),
      getClusterById: di.inject(getClusterByIdInjectable),
      requestClusterActivation: di.inject(requestClusterActivationInjectable),
      navigateToSettings: di.inject(navigateToMultiViewSettingsInjectable),
      pressedClusterFrame: di.inject(pressedClusterFrameInjectable),
      getDuplicates: di.inject(multiViewDuplicatesInjectable),
    };
  },
});
