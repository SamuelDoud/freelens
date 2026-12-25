/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import changeStyles from "../../../features/change-records/renderer/change-records.module.scss";
import lockCoverageInjectable from "../../../features/change-records/renderer/lock-coverage.injectable";
import checkStyles from "../../../features/cluster-checks/renderer/cluster-checks.module.scss";
import findingSeverityByUidInjectable from "../../../features/cluster-checks/renderer/finding-severity-by-uid.injectable";
import { ListFindingsCount } from "../../../features/cluster-checks/renderer/list-findings-count";
import removeOneByOneInjectable from "../item-object-list/remove-one-by-one.injectable";
import kubeObjectDeleteServiceInjectable from "../kube-object-menu/kube-object-delete-service.injectable";
import "./kube-object-list-layout.scss";

import { Icon } from "@freelensapp/icon";
import { kubeObjectListLayoutColumnInjectionToken } from "@freelensapp/list-layout";
import { TooltipPosition } from "@freelensapp/tooltip";
import { cssNames, hasTypedProperty, isDefined, isObject, isString, noop } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { throttle } from "es-toolkit";
import { sortBy } from "es-toolkit/compat";
import { action, computed } from "mobx";
import { observer } from "mobx-react";
import React from "react";
import { getKubeObjectSearchFields } from "../../../features/advanced-search/renderer/kube-object-search-fields";
import { InlineDetailsPanel } from "../../../features/inline-details/renderer/inline-details-panel";
import userPreferencesStateInjectable from "../../../features/user-preferences/common/state.injectable";
import watchReconnectInjectable from "../../k8s/watch-reconnect/watch-reconnect.injectable";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import { ResourceKindMap, ResourceNames } from "../../utils/rbac";
import { ItemListLayout } from "../item-object-list/list-layout";
import { rowsCannotBeDisabled } from "../item-object-list/row-customization";
import kubeSelectedUrlParamInjectable from "../kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../kube-detail-params/toggle-details.injectable";
import { KubeObjectMenu } from "../kube-object-menu";
import { MenuControls } from "../menu";
import { releasedMenuControls } from "../menu/released-menu-controls";
import { NamespaceSelectFilter } from "../namespaces/namespace-select-filter";
import { getCellOrder } from "./cell-order";

import type { KubeApi } from "@freelensapp/kube-api";
import type { KubeJsonApiDataFor, KubeObject } from "@freelensapp/kube-object";
import type { GeneralKubeObjectListLayoutColumn, SpecificKubeListLayoutColumn } from "@freelensapp/list-layout";

import type { IComputedValue } from "mobx";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { WatchReconnect } from "../../../common/k8s-api/watch-reconnect";
import type { SearchField } from "../../../features/advanced-search/common/conditions";
import type { AdvancedSearchView } from "../../../features/advanced-search/renderer/advanced-search-panel";
import type { LockCoverage } from "../../../features/change-records/renderer/lock-coverage.injectable";
import type { CheckSeverity } from "../../../features/cluster-checks/common/finding";
import type { UserPreferencesState } from "../../../features/user-preferences/common/state.injectable";
import type { SubscribableStore, SubscribeStores } from "../../kube-watch-api/kube-watch-api";
import type { PageParam } from "../../navigation/page-param";
import type { ItemListLayoutProps, ItemListStore } from "../item-object-list/list-layout";
import type { RemoveOneByOne } from "../item-object-list/remove-one-by-one.injectable";
import type { ToggleKubeDetailsPane } from "../kube-detail-params/toggle-details.injectable";
import type { KubeObjectDeleteService } from "../kube-object-menu/kube-object-delete-service.injectable";

export type KubeItemListStore<K extends KubeObject> = ItemListStore<K, false> &
  SubscribableStore & {
    getByPath: (path: string) => K | undefined;
    readonly contextItems: K[];
  };

export interface KubeObjectListLayoutProps<
  K extends KubeObject,
  _ extends KubeApi<K, D>,
  D extends KubeJsonApiDataFor<K>,
> extends Omit<ItemListLayoutProps<K, false>, "getItems" | "dependentStores" | "preloadStores"> {
  items?: K[];
  getItems?: () => K[];
  store: KubeItemListStore<K>;
  dependentStores?: SubscribableStore[];
  subscribeStores?: boolean;

  /**
   * Customize resource name for e.g. search input ("Search <ResourceName>..."")
   * If not provided, ResourceNames is used instead with a fallback to resource kind.
   */
  resourceName?: string;
  columns?: SpecificKubeListLayoutColumn<K>[];

  /**
   * Fields of this kind that advanced search can put conditions on, besides the
   * name, namespace, age, labels, annotations and owners every list has.
   */
  searchFields?: SearchField<K>[];
}

interface Dependencies {
  subscribeToStores: SubscribeStores;
  kubeSelectedUrlParam: PageParam<string>;
  toggleKubeDetailsPane: ToggleKubeDetailsPane;
  generalColumns: GeneralKubeObjectListLayoutColumn[];
  preferences: UserPreferencesState;
  watchReconnect: WatchReconnect;
  findingSeverityByUid: IComputedValue<ReadonlyMap<string, CheckSeverity>>;
  lockCoverage: LockCoverage;
  kubeObjectDeleteService: KubeObjectDeleteService;
  removeOneByOne: RemoveOneByOne;
}

const matchesApiFor = (api: SubscribableStore["api"]) => (column: GeneralKubeObjectListLayoutColumn) =>
  column.kind === api.kind &&
  (isString(api.apiVersionWithGroup) ? [column.apiVersion].flat().includes(api.apiVersionWithGroup) : true);

// Takes the state as an argument: it is rendered from within the derivation of
// ItemListLayout, where mobx-react forbids reading this.props.
const renderClusterUnreachable = (unreachable: boolean) =>
  unreachable ? (
    <Icon
      material="sync_problem"
      className="cluster-unreachable"
      data-testid="kube-object-list-layout-cluster-unreachable"
      tooltip={{
        children: "Freelens cannot reach the cluster. The list may be out of date until it reconnects.",
        preferredPositions: TooltipPosition.BOTTOM,
      }}
    />
  ) : null;

const getLoadErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    if (error.cause) {
      return `${error.message}: ${getLoadErrorMessage(error.cause)}`;
    }

    return error.message;
  }

  if (isObject(error) && hasTypedProperty(error, "message", isString)) {
    return error.message;
  }

  return `${String(error)}`;
};

interface LoadErrorsProps {
  stores: SubscribableStore[];
}

// An observer of its own that reads the errors of the stores, so that a change
// of them renders the warning only, not the whole layout.
const LoadErrors = observer(({ stores }: LoadErrorsProps) => {
  const loadErrors = stores.flatMap((store) => store.loadErrors ?? []);

  if (loadErrors.length === 0) {
    return null;
  }

  return (
    <Icon
      material="warning"
      className="load-error"
      data-testid="kube-object-list-layout-load-errors"
      tooltip={{
        children: (
          <>
            {loadErrors.map((error, index) => (
              <p key={index}>{getLoadErrorMessage(error)}</p>
            ))}
          </>
        ),
        preferredPositions: TooltipPosition.BOTTOM,
      }}
    />
  );
});

@observer
class NonInjectedKubeObjectListLayout<
  K extends KubeObject,
  A extends KubeApi<K, D>,
  D extends KubeJsonApiDataFor<K>,
> extends React.Component<KubeObjectListLayoutProps<K, A, D> & Dependencies> {
  static defaultProps = {
    subscribeStores: true,
  };

  private readonly disposers: (() => void)[] = [];
  private readonly menuControls = new Map<string, MenuControls>();

  // The selected item is looked up in a computed over the store and the URL param it was made for,
  // not this.props, which mobx-react 9 forbids inside a derivation. The list renders again only when
  // the item itself changes, not on every change of the store's items.
  private selectedItemMemo?: {
    store: KubeItemListStore<K>;
    kubeSelectedUrlParam: PageParam<string>;
    value: IComputedValue<K | undefined>;
  };

  get selectedItem(): K | undefined {
    const { store, kubeSelectedUrlParam } = this.props;
    let memo = this.selectedItemMemo;

    if (!memo || memo.store !== store || memo.kubeSelectedUrlParam !== kubeSelectedUrlParam) {
      memo = this.selectedItemMemo = {
        store,
        kubeSelectedUrlParam,
        value: computed(() => {
          const path = kubeSelectedUrlParam.get();

          // No path selects nothing: no need to look through the items for it.
          return path ? store.getByPath(path) : undefined;
        }),
      };
    }

    return memo.value.get();
  }

  // The same views and getter for the same inputs, so that what is handed down does not look new on
  // every render.
  private defaultViewMemo?: {
    api: KubeItemListStore<K>["api"];
    resourceName: string;
    searchFields?: SearchField<K>[];
    view: AdvancedSearchView<K>;
  };

  private getItemsMemo?: { items?: K[]; store: KubeItemListStore<K>; getItems: () => K[] };

  componentDidMount() {
    const { subscribeStores } = this.props;

    if (subscribeStores) {
      // The errors are the stores' own (see LoadErrors). The callback is
      // still given, because a load without one fails at the first list that
      // fails instead of showing what the others listed.
      // The list comes first: the stores it only reads from, such as the events of the pods'
      // status, do not take the cluster's watches of single namespaces from it.
      const [listed, ...dependent] = this.getStores();

      this.disposers.push(
        this.props.subscribeToStores([listed], { onLoadFailure: noop }),
        this.props.subscribeToStores(dependent, { onLoadFailure: noop, background: true }),
      );
    }
  }

  private getStores(): SubscribableStore[] {
    const { store, dependentStores = [] } = this.props;

    return Array.from(new Set([store, ...dependentStores]));
  }

  componentWillUnmount() {
    this.disposers.forEach((dispose) => dispose());
  }

  private registerControls = (id: string) => (controls: MenuControls) => {
    // A row that left the screen releases its menu: keep nothing for it, as a list that is
    // scrolled through would otherwise hold an entry for every row it ever showed.
    if (controls === releasedMenuControls) {
      this.menuControls.delete(id);
    } else {
      this.menuControls.set(id, controls);
    }
  };

  private getDefaultView(resourceName: string): AdvancedSearchView<K> {
    const { store, searchFields } = this.props;
    const memo = this.defaultViewMemo;

    if (memo && memo.api === store.api && memo.resourceName === resourceName && memo.searchFields === searchFields) {
      return memo.view;
    }

    const view: AdvancedSearchView<K> = {
      viewKey: `${store.api.apiVersionWithGroup}/${store.api.kind}`,
      viewTitle: resourceName,
      fields: [...getKubeObjectSearchFields<K>(store.api.isNamespaced), ...(searchFields ?? [])],
    };

    this.defaultViewMemo = { api: store.api, resourceName, searchFields, view };

    return view;
  }

  private getItemsOf(items: K[] | undefined, store: KubeItemListStore<K>): () => K[] {
    const memo = this.getItemsMemo;

    if (memo && memo.items === items && memo.store === store) {
      return memo.getItems;
    }

    // Read captured locals, not this.props: ItemListLayout invokes getItems
    // from within its own derivation, where mobx-react 9 forbids this.props.
    const getItems = () => items || store.contextItems;

    this.getItemsMemo = { items, store, getItems };

    return getItems;
  }

  private removalStores = new WeakMap<object, object>();

  /**
   * The list's store, with its bulk removal going through the change pipeline: one object after
   * the other, each tried in a dry run, with a precondition, and recorded. The list's own
   * confirmation asks first; the pipeline asks again only about a lock or a conflict. Cancel in
   * either stops before the next object.
   */
  private storeForRemoval<S extends object>(store: S): S {
    const kubeStore = store as Partial<KubeObjectStore<K>>;

    if (typeof kubeStore.remove !== "function" || typeof kubeStore.removeItems !== "function" || !("api" in store)) {
      return store;
    }

    let wrapped = this.removalStores.get(store);

    if (!wrapped) {
      const { kubeObjectDeleteService, removeOneByOne } = this.props;
      const removeItems = async (items: K[], signal?: AbortSignal) => {
        const removed: K[] = [];
        // Every change of the selection renders the whole list, so the objects are unselected in
        // groups: at most every 250 ms, and with the last of them.
        const unselectRemoved = throttle(
          action(() => removed.splice(0).forEach((item) => kubeStore.unselect?.(item))),
          250,
          { edges: ["trailing"] },
        );

        try {
          await removeOneByOne(
            items,
            async (item) => {
              const { result } = (await kubeObjectDeleteService.delete(item, "delete")).outcome;

              if (result === "succeeded") {
                removed.push(item);
                unselectRemoved();

                return "removed";
              }

              return result === "cancelled" ? "cancelled" : "kept";
            },
            signal,
          );
        } finally {
          unselectRemoved.flush();
        }
      };

      wrapped = new Proxy(store, {
        get: (target, property) => {
          if (property === "removeItems") return removeItems;
          if (property === "removeSelectedItems") {
            return (signal?: AbortSignal) => removeItems([...(kubeStore.selectedItems ?? [])], signal);
          }

          const value = Reflect.get(target, property, target);

          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      this.removalStores.set(store, wrapped);
    }

    return wrapped as S;
  }

  render() {
    const {
      className,
      customizeHeader,
      store,
      items,
      dependentStores,
      toggleKubeDetailsPane: toggleDetails,
      onDetails,
      renderTableContents,
      renderTableHeader,
      columns,
      generalColumns,
      sortingCallbacks = {},
      customizeTableRowProps,
      searchFields = [],
      advancedSearch,
      watchReconnect,
      kubeSelectedUrlParam,
      ...layoutProps
    } = this.props;
    const detailsItem = this.selectedItem;
    const resourceName = this.props.resourceName || ResourceNames[ResourceKindMap[store.api.kind]] || store.api.kind;
    const advancedSearchView = advancedSearch ?? this.getDefaultView(resourceName);
    const targetColumns = [...(columns ?? []), ...generalColumns.filter(matchesApiFor(store.api))];

    void dependentStores;

    // The stores it loads itself: a store it shows but does not load, such as
    // one given with subscribeStores off, has errors of loads that are not its.
    const loadErrorStores = this.props.subscribeStores ? this.getStores() : [];

    targetColumns.forEach((col) => {
      if (col.sortingCallBack) {
        sortingCallbacks[col.id] = col.sortingCallBack;
      }
    });

    // The order of the cells depends on how many of them the list gives and on the columns, not on the
    // item, so it is worked out once for each count and not for every row.
    const priorityOrders = new Map<number, number[]>();
    const getPriorityOrder = (contentCount: number) => {
      let order = priorityOrders.get(contentCount);

      if (!order) {
        order = getCellOrder(
          contentCount,
          targetColumns.map((col) => col.priority),
        );
        priorityOrders.set(contentCount, order);
      }

      return order;
    };

    const headers = sortBy(
      [...(renderTableHeader || []).map((header, index) => ({ priority: 20 - index, header })), ...targetColumns],
      (v) => -v.priority,
    ).map((col) => col.header);

    const { findingSeverityByUid, lockCoverage } = this.props;
    const getTableRowCustomizations = (item: K) => {
      const id = `menu-actions-for-kube-object-menu-for-${item.getId()}`;
      const baseProps = customizeTableRowProps?.(item) ?? {};
      // A row whose object the checks found a problem with is marked on its edge.
      const severity = findingSeverityByUid.get().get(item.getId());
      const findingClass =
        severity === "critical" ? checkStyles.rowCritical : severity === "warning" ? checkStyles.rowWarning : undefined;

      return {
        id,
        ...baseProps,
        // A row whose object someone locked is marked on its other edge.
        className: cssNames(baseProps.className, findingClass, {
          [changeStyles.lockedRow]: lockCoverage.of(item).length > 0,
        }),
        onContextMenu: (evt: React.MouseEvent<HTMLDivElement>) => {
          baseProps.onContextMenu?.(evt);

          const controls = this.menuControls.get(id);

          if (!controls) {
            return;
          }

          evt.preventDefault();
          evt.stopPropagation();

          const cursorPosition = { x: evt.clientX, y: evt.clientY };
          const contextTarget = evt.currentTarget as HTMLElement;

          for (const [otherId, otherControls] of this.menuControls.entries()) {
            if (otherId !== id) {
              otherControls.close();
            }
          }

          requestAnimationFrame(() => {
            controls.open({ cursorPosition, contextTarget });
          });
        },
      };
    };

    // Only what the caller's customization returns can disable a row.
    const rowCustomization = customizeTableRowProps
      ? getTableRowCustomizations
      : Object.assign(getTableRowCustomizations, { [rowsCannotBeDisabled]: true as const });

    return (
      <ItemListLayout<K, false>
        className={cssNames("KubeObjectListLayout", className)}
        store={this.storeForRemoval(store)}
        getItems={this.getItemsOf(items, store)}
        preloadStores={false} // loading handled in kubeWatchApi.subscribeStores()
        detailsItem={detailsItem}
        customizeHeader={[
          ({ filters, searchProps, info, ...headerPlaceHolders }) => ({
            filters: (
              <>
                {filters}
                {store.api.isNamespaced && (
                  <NamespaceSelectFilter id="kube-object-list-layout-namespace-select-input" />
                )}
              </>
            ),
            searchProps: {
              ...searchProps,
              placeholder: `Search ${resourceName}...`,
            },
            info: (
              <>
                {info}
                <ListFindingsCount kind={store.api.kind} />
                <LoadErrors stores={loadErrorStores} />
                {renderClusterUnreachable(watchReconnect.isClusterUnreachable)}
              </>
            ),
            ...headerPlaceHolders,
          }),
          ...[customizeHeader].filter(isDefined).flat(),
        ]}
        renderItemMenu={(item) => (
          <KubeObjectMenu
            id={item.getId()}
            object={item}
            onMenuReady={this.registerControls(`menu-actions-for-kube-object-menu-for-${item.getId()}`)}
          />
        )}
        onDetails={onDetails ?? ((item) => toggleDetails(item.selfLink))}
        inlineDetails={{
          render: (item) => <InlineDetailsPanel object={item} />,
          rowClickExpands: () => this.props.preferences.rowClickAction === "expand",
        }}
        sortingCallbacks={sortingCallbacks}
        renderTableHeader={headers}
        renderTableContents={(item) => {
          const contents = [...renderTableContents(item), ...targetColumns.map((col) => col.content(item))];

          return getPriorityOrder(contents.length - targetColumns.length).map((position) => contents[position]);
        }}
        spinnerTestId="kube-object-list-layout-spinner"
        advancedSearch={advancedSearchView}
        {...layoutProps}
        customizeTableRowProps={rowCustomization}
      />
    );
  }
}

export const KubeObjectListLayout = withInjectables<
  Dependencies,
  KubeObjectListLayoutProps<
    KubeObject,
    KubeApi<KubeObject, KubeJsonApiDataFor<KubeObject>>,
    KubeJsonApiDataFor<KubeObject>
  >
>(NonInjectedKubeObjectListLayout, {
  getProps: (di, props) => ({
    ...props,
    subscribeToStores: di.inject(subscribeStoresInjectable),
    kubeSelectedUrlParam: di.inject(kubeSelectedUrlParamInjectable),
    toggleKubeDetailsPane: di.inject(toggleKubeDetailsPaneInjectable),
    generalColumns: di.injectMany(kubeObjectListLayoutColumnInjectionToken),
    preferences: di.inject(userPreferencesStateInjectable),
    watchReconnect: di.inject(watchReconnectInjectable),
    findingSeverityByUid: di.inject(findingSeverityByUidInjectable),
    lockCoverage: di.inject(lockCoverageInjectable),
    kubeObjectDeleteService: di.inject(kubeObjectDeleteServiceInjectable),
    removeOneByOne: di.inject(removeOneByOneInjectable),
  }),
}) as <K extends KubeObject, A extends KubeApi<K, D>, D extends KubeJsonApiDataFor<K> = KubeJsonApiDataFor<K>>(
  props: KubeObjectListLayoutProps<K, A, D>,
) => React.ReactElement;
