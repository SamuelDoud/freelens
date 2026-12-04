/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "../../../../renderer/components/kube-object-list-layout/kube-object-list-layout.scss";
import "../../../../renderer/components/workloads-pods/pods.scss";

import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import React, { useEffect, useMemo, useState } from "react";
import clusterFrameHandlerInjectable from "../../../../renderer/components/cluster-manager/cluster-frame-handler.injectable";
import { ItemListLayout } from "../../../../renderer/components/item-object-list/list-layout";
import { MenuActions, MenuItem } from "../../../../renderer/components/menu";
import { SelectionFilter } from "../../../../renderer/components/namespaces/namespace-select-filter";
import isSelectionModifierKeyInjectable from "../../../../renderer/components/namespaces/namespace-select-filter-model/is-selection-modifier-key.injectable";
import requestClusterActivationInjectable from "../../../cluster/activation/renderer/request-activation.injectable";
import getClusterByIdInjectable from "../../../cluster/storage/common/get-by-id.injectable";
import { columnsOf } from "./combined-columns";
import combinedFiltersInjectable from "./combined-filters.injectable";
import { combinedFrames } from "./combined-frames";
import { combinedKinds } from "./combined-kinds";
import styles from "./combined-view.module.scss";
import { CombinedViewModel } from "./combined-view-model";

import type { ClusterFrameHandler } from "../../../../renderer/components/cluster-manager/cluster-frame-handler";
import type { IsSelectionModifierKey } from "../../../../renderer/components/namespaces/namespace-select-filter-model/is-selection-modifier-key.injectable";
import type { RequestClusterActivation } from "../../../cluster/activation/common/request-token";
import type { GetClusterById } from "../../../cluster/storage/common/get-by-id.injectable";
import type { MultiView } from "../../common/multiview";
import type { CombinedFilters } from "./combined-filters.injectable";
import type { CombinedItem } from "./combined-item";

export interface CombinedViewProps {
  view: MultiView;
  /** The clusters left out because another of the multiview is the same cluster as the same user. */
  duplicates: () => ReadonlySet<string>;
  /** What is to be said above the list, such as how to resolve duplicates. */
  banner?: React.ReactNode;
}

interface Dependencies {
  clusterFrames: ClusterFrameHandler;
  getClusterById: GetClusterById;
  getFilters: (multiviewId: string) => CombinedFilters;
  isSelectionModifierKey: IsSelectionModifierKey;
  requestClusterActivation: RequestClusterActivation;
}

/** The share of the width the list keeps when a pane is open beside it, in percent. */
const listShare = 55;
const paneTitleHeight = 30;

const noSelection = {
  getTotalCount: () => 0,
  isSelected: () => false,
  toggleSelection: () => {},
  isSelectedAll: () => false,
  toggleSelectionAll: () => {},
  pickOnlySelected: () => [],
  removeItems: async () => {},
  selectedItems: [],
};

const ClusterStates = observer(
  ({
    model,
    clusterIds,
    getClusterById,
    requestClusterActivation,
    duplicates,
  }: {
    model: CombinedViewModel;
    clusterIds: readonly string[];
    getClusterById: GetClusterById;
    requestClusterActivation: RequestClusterActivation;
    duplicates: ReadonlySet<string>;
  }) => (
    <div className={styles.states} data-testid="combined-cluster-states">
      {clusterIds.map((clusterId) => {
        const cluster = getClusterById(clusterId);
        const selected = model.clusters.contextNames.includes(clusterId);
        const state = model.session.rows.stateOf(clusterId);
        const disconnected = !cluster || cluster.disconnected.get();
        const label = !cluster
          ? "removed"
          : duplicates.has(clusterId)
            ? "same as another"
            : disconnected
              ? "disconnected"
              : !selected
                ? "filtered out"
                : state?.error
                  ? state.error
                  : state?.loaded
                    ? `${state.count}`
                    : "loading…";

        return (
          <span
            key={clusterId}
            className={cssNames(styles.state, {
              [styles.off]: !selected || disconnected || duplicates.has(clusterId),
              [styles.failed]: Boolean(selected && state?.error),
            })}
            data-testid={`combined-cluster-state-${clusterId}`}
          >
            <b>{cluster?.name.get() ?? clusterId}</b>
            <span>{label}</span>
            {cluster && disconnected && !duplicates.has(clusterId) && (
              <button type="button" onClick={() => requestClusterActivation({ clusterId })}>
                Connect
              </button>
            )}
          </span>
        );
      })}
    </div>
  ),
);

/**
 * The objects of all the clusters of a multiview in one list, with a Cluster
 * column and a Cluster filter. Each cluster's frame reads its cluster and
 * sends compact rows; an object's details, and everything done to it, open
 * in the frame of its own cluster, in the pane beside the list.
 */
const NonInjectedCombinedView = observer(
  ({
    view,
    duplicates,
    banner,
    clusterFrames,
    getClusterById,
    getFilters,
    isSelectionModifierKey,
    requestClusterActivation,
  }: CombinedViewProps & Dependencies) => {
    const [model] = useState(
      () =>
        new CombinedViewModel({
          frames: combinedFrames(clusterFrames),
          filters: getFilters(view.id),
          clusterIds: () => view.clusterIds.filter((clusterId) => getClusterById(clusterId)),
          clusterName: (clusterId) => getClusterById(clusterId)?.name.get() ?? clusterId,
          isConnected: (clusterId) => getClusterById(clusterId)?.disconnected.get() === false,
          duplicates,
          isSelectionModifierKey,
        }),
    );
    const kind = model.kind;
    const columns = useMemo(() => columnsOf(kind), [kind]);
    const pane = model.pane;
    const working = view.clusterIds.filter((clusterId) => getClusterById(clusterId));

    useEffect(() => model.start(), [model]);

    useEffect(() => {
      clusterFrames.setVisibleClusters(
        pane
          ? [{ clusterId: pane.clusterId, rect: { left: listShare, top: 0, width: 100 - listShare, height: 100 } }]
          : [],
        paneTitleHeight,
        working,
      );
      clusterFrames.setActivePane(pane?.clusterId ?? null);
    }, [pane, working.join(",")]);

    useEffect(() => () => clusterFrames.clearVisibleCluster(), []);

    const store = {
      ...noSelection,
      isLoaded: model.isLoaded,
      failedLoading: false,
      getTotalCount: () => model.items.length,
    };
    const paneCluster = pane && getClusterById(pane.clusterId);
    const detailsItem = pane?.kind === "details" ? model.items.find((item) => item.getId() === pane.itemId) : undefined;

    return (
      <div className={styles.combined} data-testid="combined-view">
        <nav className={styles.kinds}>
          {combinedKinds.map((each) => (
            <button
              type="button"
              key={each.id}
              className={cssNames(styles.kind, { [styles.active]: each.id === kind.id })}
              onClick={() => model.setKind(each.id)}
              data-testid={`combined-kind-${each.id}`}
            >
              <Icon small material={each.icon} />
              <span>{each.title}</span>
            </button>
          ))}
          <div className={styles.otherKinds}>
            <span className={styles.otherTitle}>Everything else, per cluster</span>
            {working.map((clusterId) => (
              <button
                type="button"
                key={clusterId}
                className={cssNames(styles.kind, {
                  [styles.active]: pane?.kind === "cluster" && pane.clusterId === clusterId,
                })}
                onClick={() => model.openCluster(clusterId)}
                disabled={!model.canOpen(clusterId)}
                data-testid={`combined-open-cluster-${clusterId}`}
              >
                <Icon small material="open_in_new" />
                <span>{getClusterById(clusterId)?.name.get() ?? clusterId}</span>
              </button>
            ))}
          </div>
        </nav>
        <div className={styles.list} style={pane ? { right: `${100 - listShare}%` } : undefined}>
          {banner}
          <ClusterStates
            model={model}
            clusterIds={working}
            getClusterById={getClusterById}
            requestClusterActivation={requestClusterActivation}
            duplicates={duplicates()}
          />
          <ItemListLayout<CombinedItem, false>
            key={kind.id}
            className={cssNames("KubeObjectListLayout", kind.className, styles.table)}
            store={store}
            getItems={() => model.items}
            preloadStores={false}
            tableId={`multiview_combined_${kind.id}`}
            isConfigurable
            isSelectable={false}
            defaultHiddenTableColumns={[...(kind.defaultHiddenColumns ?? [])]}
            searchFilters={columns.search}
            searchFiltersArePure
            renderHeaderTitle={kind.title}
            renderTableHeader={columns.header}
            renderTableContents={columns.content}
            sortingCallbacks={columns.sorting}
            detailsItem={detailsItem}
            onDetails={(item) => model.showDetails(item)}
            renderItemMenu={(item) => (
              <MenuActions id={`combined-menu-${item.getId()}`}>
                <MenuItem onClick={() => model.showDetails(item)}>Details</MenuItem>
                <MenuItem
                  onClick={() =>
                    model.openCluster(
                      item.clusterId,
                      `${kind.clusterPath}?kube-details=${encodeURIComponent(item.selfLink)}`,
                    )
                  }
                >
                  {`Open in ${item.clusterName}`}
                </MenuItem>
              </MenuActions>
            )}
            spinnerTestId="combined-list-spinner"
            customizeHeader={({ filters, searchProps, info, ...placeholders }) => ({
              filters: (
                <>
                  {filters}
                  <SelectionFilter
                    id="combined-cluster-filter"
                    testId="combined-cluster-filter"
                    model={model.clusterFilter}
                    placeholder={() => clusterPlaceholder(model, getClusterById)}
                  />
                  {kind.namespaced && (
                    <SelectionFilter
                      id="combined-namespace-filter"
                      testId="combined-namespace-filter"
                      model={model.namespaceFilter}
                      placeholder={() => namespacePlaceholder(model)}
                    />
                  )}
                </>
              ),
              searchProps: { ...searchProps, placeholder: `Search ${kind.title}...` },
              info: <span data-testid="combined-list-count">{info}</span>,
              ...placeholders,
            })}
          />
        </div>
        {pane && (
          <div
            className={styles.paneTitle}
            style={{ left: `${listShare}%`, height: paneTitleHeight }}
            data-testid="combined-pane-title"
          >
            <Icon small material={pane.kind === "details" ? "description" : "device_hub"} />
            <span className={styles.paneName}>
              {pane.kind === "details" ? pane.title : (paneCluster?.name.get() ?? pane.clusterId)}
            </span>
            <Icon
              small
              material="close"
              interactive
              tooltip="Close"
              onClick={() => model.closePane()}
              data-testid="combined-pane-close"
            />
          </div>
        )}
      </div>
    );
  },
);

const clusterPlaceholder = (model: CombinedViewModel, getClusterById: GetClusterById) => {
  if (model.clusters.areAllSelectedImplicitly) {
    return "All clusters";
  }

  const names = model.clusters.selected.map((clusterId) => getClusterById(clusterId)?.name.get() ?? clusterId);

  return `${names.length === 1 ? "Cluster" : "Clusters"}: ${names.join(", ")}`;
};

const namespacePlaceholder = (model: CombinedViewModel) => {
  if (model.namespaces.areAllSelectedImplicitly) {
    return "All namespaces";
  }

  const names = model.namespaces.selected;

  return `${names.length === 1 ? "Namespace" : "Namespaces"}: ${names.join(", ")}`;
};

export const CombinedView = withInjectables<Dependencies, CombinedViewProps>(NonInjectedCombinedView, {
  getProps: (di, props) => ({
    ...props,
    clusterFrames: di.inject(clusterFrameHandlerInjectable),
    getClusterById: di.inject(getClusterByIdInjectable),
    getFilters: di.inject(combinedFiltersInjectable),
    isSelectionModifierKey: di.inject(isSelectionModifierKeyInjectable),
    requestClusterActivation: di.inject(requestClusterActivationInjectable),
  }),
});
