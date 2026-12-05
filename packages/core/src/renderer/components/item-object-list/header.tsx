/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./item-list-layout.scss";

import { cssNames, isDefined } from "@freelensapp/utilities";
import { observer } from "mobx-react";
import React from "react";
import { AdvancedSearchControls } from "../../../features/advanced-search/renderer/advanced-search-panel";
import { SearchInputUrl } from "../input";

import type { ItemObject } from "@freelensapp/list-layout";
import type { IClassName, StrictReactNode } from "@freelensapp/utilities";

import type { LoadingProgress } from "../../../common/item.store";
import type { AdvancedSearchView } from "../../../features/advanced-search/renderer/advanced-search-panel";
import type { HeaderCustomizer, HeaderPlaceholders, ItemListStore, ListLayoutSearchFilter } from "./list-layout";
import type { Filter } from "./page-filters/store";

const formatNames = (names: string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export const formatLoadingProgress = ({ loaded, total, namespaces }: LoadingProgress): string => {
  const items =
    total !== undefined
      ? `Loading… ${loaded.toLocaleString()} / ${total.toLocaleString()} items`
      : `Loading… ${loaded.toLocaleString()} items`;

  if (!namespaces) {
    return items;
  }

  const counted = `${items} · ${namespaces.done.toLocaleString()} of ${namespaces.total.toLocaleString()} namespaces`;

  if (!namespaces.waitingOn.length) {
    return counted;
  }

  const noun = namespaces.waitingOn.length === 1 ? "namespace" : "namespaces";

  return `${counted}, waiting on ${noun} ${formatNames(namespaces.waitingOn)}`;
};

export const formatInterval = (ms: number) => {
  const seconds = Math.round(ms / 1000);

  if (seconds < 90) {
    return `${seconds} s`;
  }

  const minutes = Math.floor(seconds / 60);

  return `${minutes}${seconds % 60 >= 30 ? "½" : ""} min`;
};

/** Says that some namespaces lag: they are listed again now and then instead of watched. */
export const formatListedNamespaces = ({ count, intervalMs }: { count: number; intervalMs: number }): string =>
  `${count.toLocaleString()} ${count === 1 ? "namespace is" : "namespaces are"} listed again every ${formatInterval(intervalMs)} instead of watched; select fewer namespaces to watch them live`;

export interface ItemListLayoutHeaderProps<I extends ItemObject, PreLoadStores extends boolean> {
  getItems: () => I[];
  getFilters: () => Filter[];
  toggleFilters: () => void;

  store: ItemListStore<I, PreLoadStores>;
  searchFilters?: ListLayoutSearchFilter<I>[];
  advancedSearch?: AdvancedSearchView<I>;
  getHasAdvancedSearchFilter?: () => boolean;

  // header (title, filtering, searching, etc.)
  showHeader?: boolean;
  headerClassName?: IClassName;
  renderHeaderTitle?: StrictReactNode | (() => StrictReactNode);
  customizeHeader?: HeaderCustomizer | HeaderCustomizer[];
}

@observer
export class ItemListLayoutHeader<I extends ItemObject, PreLoadStores extends boolean> extends React.Component<
  ItemListLayoutHeaderProps<I, PreLoadStores>
> {
  render() {
    const {
      showHeader,
      customizeHeader,
      renderHeaderTitle,
      headerClassName,
      searchFilters = [],
      advancedSearch,
      getHasAdvancedSearchFilter = () => false,
      getItems,
      store,
      getFilters,
      toggleFilters,
    } = this.props;

    if (!showHeader) {
      return null;
    }

    const renderInfo = () => {
      const allItemsCount = store.getTotalCount();
      const itemsCount = getItems().length;
      const { loadingProgress, listedNamespaces } = store;

      if (loadingProgress && getFilters().length === 0) {
        return formatLoadingProgress(loadingProgress);
      }

      const lag = listedNamespaces ? (
        <span className="warning" data-testid="listed-namespaces-lag">
          {` · ${formatListedNamespaces(listedNamespaces)}`}
        </span>
      ) : null;

      if (getFilters().length > 0 || getHasAdvancedSearchFilter()) {
        return (
          <>
            <a onClick={toggleFilters}>Filtered</a>
            {`: ${itemsCount.toLocaleString()} / ${allItemsCount.toLocaleString()}`}
            {lag}
          </>
        );
      }

      return (
        <>
          {allItemsCount === 1 ? `${allItemsCount} item` : `${allItemsCount.toLocaleString()} items`}
          {lag}
        </>
      );
    };

    const customizeHeaderFunctions = [customizeHeader].flat().filter(isDefined);
    const renderedTitle = typeof renderHeaderTitle === "function" ? renderHeaderTitle() : renderHeaderTitle;

    const { filters, info, searchProps, title } = customizeHeaderFunctions.reduce<HeaderPlaceholders>(
      (prevPlaceholders, customizer) => customizer(prevPlaceholders),
      {
        title: <h5 className="title">{renderedTitle}</h5>,
        info: renderInfo(),
        searchProps: {},
      },
    );

    return (
      <div className={cssNames("header flex gap-4 items-center", headerClassName)}>
        {title}
        {info && <div className="info-panel grow shrink-0 basis-0">{info}</div>}
        {filters}
        {searchFilters.length > 0 && searchProps && <SearchInputUrl {...searchProps} />}
        {advancedSearch && advancedSearch.fields.length > 0 && <AdvancedSearchControls view={advancedSearch} />}
      </div>
    );
  }
}
