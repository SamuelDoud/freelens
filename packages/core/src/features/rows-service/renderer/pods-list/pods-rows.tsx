/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "../../../../renderer/components/workloads-pods/pods.scss";
import "../../../../renderer/components/kube-object-list-layout/kube-object-list-layout.scss";

import { withInjectables } from "@ogre-tools/injectable-react";
import { compareStructural, computed } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useMemo } from "react";
import { ItemListLayout } from "../../../../renderer/components/item-object-list/list-layout";
import kubeSelectedUrlParamInjectable from "../../../../renderer/components/kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../../../../renderer/components/kube-detail-params/toggle-details.injectable";
import { SiblingsInTabLayout } from "../../../../renderer/components/layout/siblings-in-tab-layout";
import { NamespaceSelectFilter } from "../../../../renderer/components/namespaces/namespace-select-filter";
import { podResourceColumnIds } from "../../../../renderer/components/workloads-pods/columns/pods-resource-column";
import podStoreInjectable from "../../../../renderer/components/workloads-pods/store.injectable";
import { checkSeverities } from "../../../cluster-checks/common/finding";
import checkResultsInjectable from "../../../cluster-checks/renderer/check-results.injectable";
import checkStyles from "../../../cluster-checks/renderer/cluster-checks.module.scss";
import { ListFindingsCount } from "../../../cluster-checks/renderer/list-findings-count";
import frameActivityInjectable from "../../../frame-activity/renderer/frame-activity.injectable";
import { pollWhileActive } from "../../../frame-activity/renderer/poll-while-active";
import isTableColumnHiddenInjectable from "../../../user-preferences/common/is-table-column-hidden.injectable";
import { podRowColumns } from "./pod-row-columns";
import { PodRowMenu } from "./pod-row-menu";
import podRowStoreInjectable from "./pod-row-store.injectable";

import type { IComputedValue } from "mobx";

import type { ListLayoutSearchFilter } from "../../../../renderer/components/item-object-list/list-layout";
import type { ToggleKubeDetailsPane } from "../../../../renderer/components/kube-detail-params/toggle-details.injectable";
import type { TableSortCallbacks } from "../../../../renderer/components/table";
import type { PodStore } from "../../../../renderer/components/workloads-pods/store";
import type { PageParam } from "../../../../renderer/navigation/page-param";
import type { CheckSeverity } from "../../../cluster-checks/common/finding";
import type { PodRowItem } from "./pod-row-item";
import type { PodRowStore } from "./pod-row-store";

interface Dependencies {
  store: PodRowStore;
  podStore: PodStore;
  /** Whether the pods' CPU and memory usage can be seen: the frame is active and a usage column shown */
  usageVisible: IComputedValue<boolean>;
  /** The worst severity of the check findings of each Pod, by "namespace/name": a row has no uid. */
  findingSeverityByPod: IComputedValue<ReadonlyMap<string, CheckSeverity>>;
  kubeSelectedUrlParam: PageParam<string>;
  toggleKubeDetailsPane: ToggleKubeDetailsPane;
}

const staticSortingCallbacks = Object.fromEntries(podRowColumns.map((column) => [column.id, column.sortingCallBack]));
const renderTableHeader = podRowColumns.map((column) => column.header);
const defaultHiddenTableColumns = ["ip", "node", "qos", ...podResourceColumnIds];

// The same array on every render keeps the text the list searches in. The quick search covers only what
// the columns show: name, namespace, status, node, QoS, owners and container names.
const searchFilters: ListLayoutSearchFilter<PodRowItem>[] = [(item) => item.getSearchTexts()];

const renderTableContents = (item: PodRowItem) => podRowColumns.map((column) => column.content(item));

/**
 * The Pods list of the experimental rows path: the same list layout, table,
 * namespace filter, sorting and details drawer, over rows from the rows
 * service instead of `Pod` objects from the pod store.
 */
const NonInjectedPodsRows = observer(
  ({
    store,
    podStore,
    usageVisible,
    findingSeverityByPod,
    kubeSelectedUrlParam,
    toggleKubeDetailsPane,
  }: Dependencies) => {
    useEffect(() => store.start(), [store]);

    // The usage is metrics-server's, by pod name: the rows carry none.
    useEffect(
      () =>
        pollWhileActive(
          usageVisible,
          () => podStore.kubeMetricsRefreshSeconds,
          () => podStore.loadKubeMetrics(),
        ),
      [podStore, usageVisible],
    );

    const sortingCallbacks = useMemo<TableSortCallbacks<PodRowItem>>(
      () => ({
        ...staticSortingCallbacks,
        cpuUsage: (item) => podStore.getKubeMetricsByName(item.getNs(), item.getName())?.cpu ?? 0,
        memoryUsage: (item) => podStore.getKubeMetricsByName(item.getNs(), item.getName())?.memory ?? 0,
      }),
      [podStore],
    );

    const detailsItem = useMemo(
      () => computed(() => store.getByPath(kubeSelectedUrlParam.get())),
      [store, kubeSelectedUrlParam],
    );

    return (
      <SiblingsInTabLayout>
        <ItemListLayout<PodRowItem, false>
          className="KubeObjectListLayout Pods"
          store={store}
          getItems={store.getContextItems}
          preloadStores={false}
          tableId="workloads_pods"
          isConfigurable
          isSelectable={false}
          defaultHiddenTableColumns={defaultHiddenTableColumns}
          columnsAddedLater={podResourceColumnIds}
          searchFilters={searchFilters}
          searchFiltersArePure
          renderHeaderTitle="Pods"
          renderTableHeader={renderTableHeader}
          renderTableContents={renderTableContents}
          sortingCallbacks={sortingCallbacks}
          customizeTableRowProps={(item) => {
            const severity = findingSeverityByPod.get().get(`${item.getNs()}/${item.getName()}`);

            return {
              className:
                severity === "critical"
                  ? checkStyles.rowCritical
                  : severity === "warning"
                    ? checkStyles.rowWarning
                    : undefined,
            };
          }}
          renderItemMenu={(item) => <PodRowMenu item={item} />}
          detailsItem={detailsItem.get()}
          onDetails={(item) => toggleKubeDetailsPane(item.selfLink)}
          spinnerTestId="kube-object-list-layout-spinner"
          customizeHeader={({ filters, searchProps, info, ...headerPlaceHolders }) => ({
            filters: (
              <>
                {filters}
                <NamespaceSelectFilter id="kube-object-list-layout-namespace-select-input" />
              </>
            ),
            searchProps: { ...searchProps, placeholder: "Search Pods..." },
            info: (
              <>
                <span data-testid="rows-list-count">{info}</span>
                <ListFindingsCount kind="Pod" />
              </>
            ),
            ...headerPlaceHolders,
          })}
        />
      </SiblingsInTabLayout>
    );
  },
);

export const PodsRows = withInjectables<Dependencies>(NonInjectedPodsRows, {
  getProps: (di) => ({
    store: di.inject(podRowStoreInjectable),
    podStore: di.inject(podStoreInjectable),
    usageVisible: (() => {
      const activity = di.inject(frameActivityInjectable);
      const isTableColumnHidden = di.inject(isTableColumnHiddenInjectable);

      return computed(
        () =>
          activity.get() &&
          !(isTableColumnHidden("workloads_pods", "cpuUsage") && isTableColumnHidden("workloads_pods", "memoryUsage")),
      );
    })(),
    findingSeverityByPod: (() => {
      const { visible } = di.inject(checkResultsInjectable);

      return computed(
        () => {
          const worst = new Map<string, CheckSeverity>();

          for (const finding of visible.get()) {
            if (finding.kind !== "Pod" || finding.namespace === undefined) continue;

            const key = `${finding.namespace}/${finding.name}`;
            const current = worst.get(key);

            if (!current || checkSeverities.indexOf(finding.severity) < checkSeverities.indexOf(current)) {
              worst.set(key, finding.severity);
            }
          }

          return worst;
        },
        { equals: compareStructural },
      );
    })(),
    kubeSelectedUrlParam: di.inject(kubeSelectedUrlParamInjectable),
    toggleKubeDetailsPane: di.inject(toggleKubeDetailsPaneInjectable),
  }),
});
