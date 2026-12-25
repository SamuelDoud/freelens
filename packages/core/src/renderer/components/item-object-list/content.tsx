/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./item-list-layout.scss";

import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { cssNames, isDefined, isReactNode, noop, prevDefault, stopPropagation } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import autoBindReact from "auto-bind/react";
import { action, computed, isObservableArray, observable, runInAction } from "mobx";
import { Observer, observer } from "mobx-react";
import React from "react";
import { KeyedItemIndex } from "../../../common/keyed-item-index";
import expandedRowsInjectable from "../../../features/inline-details/renderer/expanded-rows.injectable";
import styles from "../../../features/inline-details/renderer/inline-details.module.scss";
import { InlineRowExpansion } from "../../../features/inline-details/renderer/inline-row-expansion";
import isTableColumnHiddenInjectable from "../../../features/user-preferences/common/is-table-column-hidden.injectable";
import toggleTableColumnVisibilityInjectable from "../../../features/user-preferences/common/toggle-table-column-visibility.injectable";
import activeThemeInjectable from "../../themes/active.injectable";
import { AddRemoveButtons } from "../add-remove-buttons";
import { Checkbox } from "../checkbox";
import openConfirmDialogInjectable from "../confirm-dialog/open.injectable";
import { MenuItem } from "../menu";
import { MenuActions } from "../menu/menu-actions";
import { NoItems } from "../no-items";
import { Table, TableCell, TableHead, TableRow } from "../table";
import columnResizeStorageInjectable from "./column-resize-storage/storage.injectable";
import { checkboxCellWidth, expansionCellsWidth, getColumnsHiddenForSpace } from "./columns-fitting-width";
import { createObservableProps } from "./observable-props";
import pageFiltersStoreInjectable from "./page-filters/store.injectable";
import { rowsCannotBeDisabled } from "./row-customization";

import type { ItemObject, TableCellProps } from "@freelensapp/list-layout";
import type { IClassName, StrictReactNode } from "@freelensapp/utilities";

import type { IComputedValue } from "mobx";

import type { ExpandedRows } from "../../../features/inline-details/renderer/expanded-rows";
import type { InlineDetails } from "../../../features/inline-details/renderer/inline-details";
import type { IsTableColumnHidden } from "../../../features/user-preferences/common/is-table-column-hidden.injectable";
import type { ToggleTableColumnVisibility } from "../../../features/user-preferences/common/toggle-table-column-visibility.injectable";
import type { LensTheme } from "../../themes/lens-theme";
import type { StorageLayer } from "../../utils/storage-helper";
import type { AddRemoveButtonsProps } from "../add-remove-buttons";
import type { ConfirmDialogParams } from "../confirm-dialog";
import type { OpenConfirmDialog } from "../confirm-dialog/open.injectable";
import type { TableProps, TableRowProps, TableSortCallbacks } from "../table";
import type { ColumnResizeStorageState } from "./column-resize-storage/storage.injectable";
import type { ItemListStore } from "./list-layout";
import type { ObservableProps } from "./observable-props";
import type { Filter, PageFiltersStore } from "./page-filters/store";

const noHiddenColumns: ReadonlySet<string> = new Set();

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

// More than the rows a screen shows, with room to scroll.
const rowCacheLimit = 500;
// How many positions around the last known one a row looks for its item before it searches the array.
const locateReach = 4096;

interface ResizeState {
  columnId: string;
  startX: number;
  tableWidth: number;
  initialFlexGrowValues: Map<string, number>;
  initialColumnRight: number;
}

export interface ItemListLayoutContentProps<Item extends ItemObject, PreLoadStores extends boolean> {
  getFilters: () => Filter[];
  /** Whether conditions of the advanced search are filtering the items. */
  getHasAdvancedSearchFilter?: () => boolean;
  /** Clears the conditions of the advanced search. */
  resetAdvancedSearch?: () => void;
  tableId?: string;
  className: IClassName;
  getItems: () => Item[];
  store: ItemListStore<Item, PreLoadStores>;
  getIsReady: () => boolean; // show loading indicator while not ready
  isSelectable?: boolean; // show checkbox in rows for selecting items
  isConfigurable?: boolean;
  /** The columns to keep longest when the table is too narrow, first to last; see `ItemListLayoutProps`. */
  columnKeepOrder?: string[];
  copyClassNameFromHeadCells?: boolean;
  sortingCallbacks?: TableSortCallbacks<Item>;
  tableProps?: Partial<TableProps<Item>>; // low-level table configuration
  renderTableHeader?: (TableCellProps | undefined | null)[];
  renderTableContents: (item: Item) => (StrictReactNode | TableCellProps)[];
  renderItemMenu?: (item: Item, store: ItemListStore<Item, PreLoadStores>) => StrictReactNode;
  customizeTableRowProps?: (item: Item) => Partial<TableRowProps<Item>>;
  addRemoveButtons?: Partial<AddRemoveButtonsProps>;
  virtual?: boolean;

  // item details view
  hasDetailsView?: boolean;
  detailsItem?: Item;
  onDetails?: (item: Item) => void;
  /** Details shown under the rows, besides the side panel that `onDetails` opens. */
  inlineDetails?: InlineDetails<Item>;

  // other
  customizeRemoveDialog?: (selectedItems: Item[]) => Partial<ConfirmDialogParams>;

  spinnerTestId?: string;

  /**
   * Message to display when a store failed to load
   *
   * @default "Failed to load items"
   */
  failedToLoadMessage?: StrictReactNode;
}

interface Dependencies {
  activeTheme: IComputedValue<LensTheme>;
  pageFiltersStore: PageFiltersStore;
  openConfirmDialog: OpenConfirmDialog;
  toggleTableColumnVisibility: ToggleTableColumnVisibility;
  isTableColumnHidden: IsTableColumnHidden;
  columnResizeStorage: StorageLayer<ColumnResizeStorageState>;
  getExpandedRows: (tableId: string) => ExpandedRows;
}

@observer
export class NonInjectedItemListLayoutContent<
  Item extends ItemObject,
  PreLoadStores extends boolean,
> extends React.Component<ItemListLayoutContentProps<Item, PreLoadStores> & Dependencies> {
  private resizeState: ResizeState | null = null;
  private tableRef = React.createRef<HTMLDivElement>();
  private resizeGuideRef = React.createRef<HTMLDivElement>();

  @observable private accessor columnFlexGrow = new Map<string, number>();
  /** The pixels the text of a fitContent column needs, measured from the rows shown. */
  @observable private accessor fitWidths = new Map<string, number>();
  private fitMeasureFrame = 0;
  @observable private accessor resizeGuideX: number | null = null;
  /** The width of the table in pixels, once it is measured. */
  @observable private accessor tableWidth: number | undefined = undefined;
  private tableObserver?: ResizeObserver;

  // The columns left out because the table is too narrow for them, on top of the ones the user hides.
  // It reads the props through observableProps: a computed is a derivation, where this.props is
  // forbidden. Equal sets are the same value, so the rows render again only when the columns change.
  private readonly hiddenForSpaceComputed = computed<ReadonlySet<string>>(
    () => {
      const {
        isConfigurable,
        tableId,
        renderTableHeader = [],
        isTableColumnHidden,
        isSelectable,
        inlineDetails,
        columnKeepOrder,
      } = this.observableProps;

      if (!isConfigurable || !tableId) {
        return noHiddenColumns;
      }

      return getColumnsHiddenForSpace({
        headers: renderTableHeader,
        width: this.tableWidth,
        keepOrder: columnKeepOrder,
        measuredWidth: (header) => (header.fitContent && header.id ? this.fitWidths.get(header.id) : undefined),
        isHiddenByUser: ({ id, showWithColumn }) => isTableColumnHidden(tableId, id, showWithColumn),
        extraWidth: (isSelectable ? checkboxCellWidth : 0) + (inlineDetails ? expansionCellsWidth : 0),
      });
    },
    { equals: sameSet },
  );

  get hiddenForSpace(): ReadonlySet<string> {
    return this.hiddenForSpaceComputed.get();
  }

  // mobx-react 9 forbids reading this.props inside a derivation. getRow/getTableRow
  // (and the showColumn they call) are invoked from foreign derivations — the inner
  // <Observer> render prop and the <Table> row renderer — so they read props from
  // this observable snapshot, refreshed on every update, instead of this.props.
  private readonly propsBox: ObservableProps<ItemListLayoutContentProps<Item, PreLoadStores> & Dependencies>;

  private get observableProps() {
    return this.propsBox.current;
  }

  constructor(props: ItemListLayoutContentProps<Item, PreLoadStores> & Dependencies) {
    super(props);
    this.propsBox = createObservableProps<ItemListLayoutContentProps<Item, PreLoadStores> & Dependencies>(props);
    autoBindReact(this);
    this.loadSavedColumnWidths();
  }

  componentDidUpdate() {
    this.propsBox.update(this.props);
    this.scheduleFitMeasure();
  }

  /** The flex of a column: the user's width, else the width of its text for a fitContent one, else the cell's own. */
  private columnFlex(
    header: TableCellProps | undefined,
    own: React.CSSProperties["flex"],
  ): React.CSSProperties["flex"] {
    const id = header?.id;

    if (!id) return own;

    if (this.columnFlexGrow.has(id)) return `${this.columnFlexGrow.get(id)} 0`;

    const fitted = header.fitContent ? this.fitWidths.get(id) : undefined;

    return fitted ? `0 0 ${fitted}px` : own;
  }

  private scheduleFitMeasure() {
    if (this.fitMeasureFrame) return;

    this.fitMeasureFrame = requestAnimationFrame(() => {
      this.fitMeasureFrame = 0;
      this.measureFitColumns();
    });
  }

  @action
  private measureFitColumns() {
    for (const header of this.getVisibleHeaders()) {
      if (!header.fitContent) continue;

      const wanted = this.measureColumnContent(header.id);

      if (wanted !== undefined && Math.abs((this.fitWidths.get(header.id) ?? 0) - Math.ceil(wanted)) > 1) {
        this.fitWidths.set(header.id, Math.ceil(wanted));
      }
    }
  }

  componentDidMount() {
    this.scheduleFitMeasure();
    const element = this.tableRef.current;

    if (element && typeof ResizeObserver !== "undefined") {
      this.tableObserver = new ResizeObserver((entries) => {
        const width = entries[entries.length - 1]?.contentRect.width;

        if (width !== undefined) {
          this.setTableWidth(Math.round(width));
        }
      });
      this.tableObserver.observe(element);
    }
  }

  @action
  private setTableWidth(width: number) {
    this.tableWidth = width;
  }

  componentWillUnmount() {
    this.tableObserver?.disconnect();
    this.rowCache.clear();
    this.cleanupResizeListeners();
  }

  @action
  private loadSavedColumnWidths() {
    const { tableId, columnResizeStorage } = this.props;
    if (!tableId) return;

    const savedState = columnResizeStorage.get();
    const tableState = savedState[tableId];

    if (tableState) {
      Object.entries(tableState).forEach(([columnId, flexGrow]) => {
        this.columnFlexGrow.set(columnId, flexGrow);
      });
    }
  }

  /** The width the widest text of a column needs, in pixels: what a clipped label would need to show in full. */
  private measureColumnContent(columnId: string): number | undefined {
    const tableElement = this.tableRef.current;
    const headerCell = tableElement?.querySelector<HTMLElement>(`.TableHead .TableCell[id="${columnId}"]`);

    if (!tableElement || !headerCell?.parentElement) return undefined;

    const index = Array.prototype.indexOf.call(headerCell.parentElement.children, headerCell);
    const cells = [
      headerCell,
      ...Array.from(tableElement.querySelectorAll<HTMLElement>(".TableRow")).flatMap((row) => {
        const cell = row.children[index];

        return cell instanceof HTMLElement ? [cell] : [];
      }),
    ];
    const range = document.createRange();
    let widest = 0;

    for (const cell of cells) {
      const style = window.getComputedStyle(cell);
      const sortIcon = cell.querySelector<HTMLElement>(".sortIcon");
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + (sortIcon?.offsetWidth ?? 0);
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;

        // A range measures the text itself, also where the cell clips it
        range.selectNodeContents(node);
        widest = Math.max(widest, range.getBoundingClientRect().width + padding);
      }
    }

    return widest || undefined;
  }

  /** Double-click on the handle: the column takes the width its text needs, the others share the rest. */
  @action
  private handleResizeFit(columnId: string) {
    const tableElement = this.tableRef.current;
    const wanted = this.measureColumnContent(columnId);

    if (!tableElement || !wanted) return this.handleResizeReset(columnId);

    const headers = this.getVisibleHeaders();
    const column = headers.find((header) => header.id === columnId);

    // Already as wide as its text: the width is measured again as the rows change
    if (column && this.isFixedFit(column)) return;

    const others = headers.filter((header) => header.id !== columnId && !this.isFixedFit(header));
    const othersFlexGrow = others.reduce((sum, header) => sum + this.getColumnFlexGrow(header), 0);
    // Resize handle width and a pixel of slack keep the last glyph from touching the edge
    const width = Math.ceil(wanted) + 8;
    const rest = tableElement.offsetWidth - this.fixedFitWidth(headers, columnId) - width;

    if (rest <= 0 || othersFlexGrow <= 0) return this.handleResizeReset(columnId);

    others.forEach((header) => this.columnFlexGrow.set(header.id, this.getColumnFlexGrow(header)));
    this.columnFlexGrow.set(columnId, Math.max(0.3, (width * othersFlexGrow) / rest));
    this.saveColumnWidths();
  }

  /** A fitContent column the user has not resized: it takes the pixels its text needs, not a share of the rest. */
  private isFixedFit(header: TableCellProps): boolean {
    return !!header.fitContent && !!header.id && !this.columnFlexGrow.has(header.id) && this.fitWidths.has(header.id);
  }

  private fixedFitWidth(headers: readonly TableCellProps[], except?: string): number {
    return headers.reduce(
      (sum, header) => sum + (header.id !== except && this.isFixedFit(header) ? this.fitWidths.get(header.id!)! : 0),
      0,
    );
  }

  private saveColumnWidths() {
    const { tableId, columnResizeStorage } = this.props;

    if (!tableId) return;

    const tableState: Record<string, number> = {};

    this.columnFlexGrow.forEach((flexGrow, columnId) => {
      tableState[columnId] = Math.round(flexGrow * 100) / 100;
    });
    columnResizeStorage.merge({ [tableId]: tableState });
  }

  @action
  private handleResizeReset(columnId: string) {
    const { tableId, columnResizeStorage } = this.props;

    this.columnFlexGrow.delete(columnId);

    if (tableId) {
      const savedState = columnResizeStorage.get();
      const tableState = savedState[tableId] || {};
      delete tableState[columnId];
      columnResizeStorage.merge({ [tableId]: tableState });
    }
  }

  private handleResizeStart(columnId: string, event: MouseEvent) {
    const tableElement = this.tableRef.current;
    if (!tableElement) return;

    const headers = this.getVisibleHeaders();
    const initialFlexGrowValues = new Map<string, number>();
    headers.forEach((header) => {
      if (header.id && !this.isFixedFit(header)) {
        initialFlexGrowValues.set(header.id, this.getColumnFlexGrow(header));
      }
    });

    // The room the columns that share the rest have: the table less those that keep their pixels
    const shared = tableElement.offsetWidth - this.fixedFitWidth(headers, columnId);
    const dragged = headers.find((header) => header.id === columnId);

    if (dragged && this.isFixedFit(dragged)) {
      // Dragging a fitted column turns it into one of the sharing columns, at the width it has now
      const others = [...initialFlexGrowValues.values()].reduce((sum, value) => sum + value, 0);
      const wanted = this.fitWidths.get(columnId)!;

      initialFlexGrowValues.set(columnId, shared > wanted ? (wanted * others) / (shared - wanted) : 1);
    }

    const headerCell = tableElement.querySelector(`.TableHead .TableCell[id="${columnId}"]`) as HTMLElement;

    if (!headerCell) return;

    const tableRect = tableElement.getBoundingClientRect();
    const headerRect = headerCell.getBoundingClientRect();
    const initialColumnRight = headerRect.right - tableRect.left;

    this.resizeState = {
      columnId,
      startX: event.clientX,
      tableWidth: shared,
      initialFlexGrowValues,
      initialColumnRight,
    };

    this.resizeGuideX = initialColumnRight;

    document.addEventListener("mousemove", this.handleResizeMove);
    document.addEventListener("mouseup", this.handleResizeEnd);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }

  @action
  private handleResizeMove(event: MouseEvent) {
    if (!this.resizeState) return;

    const { columnId, startX, tableWidth, initialFlexGrowValues } = this.resizeState;
    const deltaX = event.clientX - startX;

    const headers = this.getVisibleHeaders();
    const totalInitialFlexGrow = Array.from(initialFlexGrowValues.values()).reduce((sum, val) => sum + val, 0);
    const pixelsPerFlexUnit = tableWidth / totalInitialFlexGrow;
    const deltaFlexGrow = deltaX / pixelsPerFlexUnit;

    const initialCurrentFlexGrow = initialFlexGrowValues.get(columnId);
    if (!initialCurrentFlexGrow) return;

    const newCurrentFlexGrow = Math.max(0.3, initialCurrentFlexGrow + deltaFlexGrow);
    this.columnFlexGrow.set(columnId, newCurrentFlexGrow);

    requestAnimationFrame(() => {
      const tableElement = this.tableRef.current;
      if (tableElement) {
        const headerCell = tableElement.querySelector(`.TableHead .TableCell[id="${columnId}"]`) as HTMLElement;
        if (headerCell) {
          const tableRect = tableElement.getBoundingClientRect();
          const headerRect = headerCell.getBoundingClientRect();
          const actualColumnRight = headerRect.right - tableRect.left;

          this.resizeGuideX = actualColumnRight;
        }
      }
    });

    const otherColumns = headers.filter((h) => h.id && h.id !== columnId && initialFlexGrowValues.has(h.id));
    const totalOtherInitialFlexGrow = otherColumns.reduce((sum, h) => sum + (initialFlexGrowValues.get(h.id!) || 0), 0);

    if (totalOtherInitialFlexGrow > 0) {
      otherColumns.forEach((col) => {
        if (!col.id) return;
        const initialFlexGrow = initialFlexGrowValues.get(col.id) || 0;
        const proportion = initialFlexGrow / totalOtherInitialFlexGrow;
        const adjustment = deltaFlexGrow * proportion;
        const newFlexGrow = Math.max(0.3, initialFlexGrow - adjustment);
        this.columnFlexGrow.set(col.id, newFlexGrow);
      });
    }
  }

  @action
  private handleResizeEnd() {
    const { tableId, columnResizeStorage } = this.props;

    if (tableId && this.resizeState) {
      const savedState = columnResizeStorage.get();
      const tableState = savedState[tableId] || {};

      this.columnFlexGrow.forEach((flexGrow, columnId) => {
        tableState[columnId] = Math.round(flexGrow * 100) / 100;
      });

      columnResizeStorage.merge({ [tableId]: tableState });
    }

    this.cleanupResizeListeners();
    this.resizeState = null;
    this.resizeGuideX = null;
  }

  private cleanupResizeListeners() {
    document.removeEventListener("mousemove", this.handleResizeMove);
    document.removeEventListener("mouseup", this.handleResizeEnd);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }

  private getVisibleHeaders(): (TableCellProps & { id: string })[] {
    const { renderTableHeader = [] } = this.props;
    const nonResizableIds = new Set(["checkbox", "logs", "menu"]);

    return renderTableHeader
      .filter(isDefined)
      .filter((h) => this.showColumn(h))
      .filter((h): h is TableCellProps & { id: string } => !!h.id && !nonResizableIds.has(h.id));
  }

  private getColumnFlexGrow(header: TableCellProps): number {
    if (header.id && this.columnFlexGrow.has(header.id)) {
      return this.columnFlexGrow.get(header.id)!;
    }
    return this.getDefaultFlexGrow(header);
  }

  private getDefaultFlexGrow(header: TableCellProps): number {
    if (!header.id || !this.tableRef.current) return 1;

    const headerCell = this.tableRef.current.querySelector(`.TableHead .TableCell[id="${header.id}"]`) as HTMLElement;

    if (!headerCell) return 1;

    const computedStyle = window.getComputedStyle(headerCell);
    const flexGrow = computedStyle.flexGrow;

    return flexGrow ? parseFloat(flexGrow) : 1;
  }

  // Plain getter (not @computed): reads this.props, which mobx-react 9 forbids
  // inside a derivation. Read from render, reactivity is preserved by the
  // observer render reaction.
  get failedToLoad() {
    return this.props.store.failedLoading;
  }

  /** The open rows of this list, when it shows details under its rows. */
  private get expandedRows(): ExpandedRows | undefined {
    const { inlineDetails, getExpandedRows, tableId } = this.observableProps;

    return inlineDetails ? getExpandedRows(tableId ?? "default") : undefined;
  }

  renderRow(item: Item) {
    return this.getTableRow(item);
  }

  getTableRow(item: Item) {
    // Read from observableProps: this method is called from the <Table> row
    // renderer and the <Observer> below, which are derivations other than this
    // component's own render, where mobx-react 9 forbids reading this.props.
    const {
      isSelectable,
      renderTableHeader,
      renderTableContents,
      renderItemMenu,
      store,
      hasDetailsView,
      onDetails,
      copyClassNameFromHeadCells,
      customizeTableRowProps = () => ({}),
      detailsItem,
      tableId,
      isConfigurable,
      isTableColumnHidden,
      inlineDetails,
    } = this.observableProps;
    const { isSelected } = store;
    const expandedRows = this.expandedRows;
    const id = item.getId();
    const onRowClick = () => {
      if (expandedRows && inlineDetails?.rowClickExpands()) {
        expandedRows.toggle(id);
      } else {
        onDetails?.(item);
      }
    };

    // Inline column-visibility check from the captured snapshot; this.showColumn
    // reads this.props, which is forbidden here (foreign derivation).
    const isColumnShown = ({ id: columnId, showWithColumn }: TableCellProps) =>
      (!isConfigurable || !tableId || !isTableColumnHidden(tableId, columnId, showWithColumn)) &&
      !(columnId && this.hiddenForSpace.has(columnId));

    // The key matters for a non-virtual list, where <Table> renders these rows
    // as a list; the virtual one wraps each in a keyed <div> (getRow).
    return (
      <TableRow
        key={item.getId()}
        nowrap
        searchItem={item}
        sortItem={item}
        selected={detailsItem && detailsItem.getId() === item.getId()}
        onClick={hasDetailsView ? prevDefault(onRowClick) : undefined}
        {...customizeTableRowProps(item)}
        expansion={
          expandedRows && inlineDetails && expandedRows.isShown(id) ? (
            <InlineRowExpansion rows={expandedRows} id={id}>
              {inlineDetails.render(item)}
            </InlineRowExpansion>
          ) : undefined
        }
      >
        {expandedRows && (
          <TableCell className={styles.toggleCell} onClick={prevDefault(() => expandedRows.toggle(id))}>
            <Icon
              material="chevron_right"
              className={cssNames(styles.chevron, { [styles.chevronOpen]: expandedRows.isOpen(id) })}
              data-testid={`inline-details-toggle-${id}`}
              aria-expanded={expandedRows.isOpen(id)}
            />
          </TableCell>
        )}
        {isSelectable && (
          <TableCell
            checkbox
            // isSelected() reads the whole selection, and the computed value changes only when that of this item does.
            isChecked={computed(() => isSelected(item)).get()}
            onClick={prevDefault(() => store.toggleSelection(item))}
          />
        )}
        {renderTableContents(item).map((content, index) => {
          const cellProps: TableCellProps = isReactNode(content) ? { children: content } : content;
          const headCell = renderTableHeader?.[index];

          if (copyClassNameFromHeadCells && headCell) {
            cellProps.className = cssNames(cellProps.className, headCell.className);
          }

          if (!headCell || isColumnShown(headCell)) {
            return (
              <TableCell
                key={index}
                {...cellProps}
                style={{
                  ...cellProps.style,
                  flex: this.columnFlex(headCell ?? undefined, cellProps.style?.flex),
                }}
              />
            );
          }

          return null;
        })}
        {renderItemMenu && (
          <TableCell className="menu">
            <div onClick={stopPropagation}>{renderItemMenu(item, store)}</div>
          </TableCell>
        )}
        {expandedRows && (
          <TableCell className={styles.drawerCell}>
            <Icon
              material="input"
              className={styles.drawerIcon}
              tooltip="Open in side panel"
              data-testid={`open-side-panel-${id}`}
              onClick={prevDefault(() => onDetails?.(item))}
            />
          </TableCell>
        )}
      </TableRow>
    );
  }

  // Resolving every row with a linear search makes a non-virtual list quadratic, and an index built
  // again for every items array makes a flush cost the size of the list. The index is carried from one
  // items array to the next by what changed between them (see KeyedItemIndex); the first of several
  // items with the same id wins, as with find().
  private readonly itemIndex = new KeyedItemIndex<Item>((item) => item.getId());
  private indexedItems?: Item[];
  private indexedLength = 0;

  private syncItemIndex(items: Item[]) {
    this.itemIndex.sync(items);
    this.indexedItems = items;
    this.indexedLength = items.length;
  }

  /** Where `item` is in `items`, looking around `hint` first, where it usually still is or is close to. */
  private locate(items: Item[], item: Item, hint: number): number {
    if (items[hint] === item) {
      return hint;
    }

    const reach = Math.min(locateReach, items.length);

    for (let distance = 1; distance <= reach; distance++) {
      if (items[hint - distance] === item) return hint - distance;
      if (items[hint + distance] === item) return hint + distance;
    }

    return items.indexOf(item);
  }

  private findItemById(items: Item[], uid: string): Item | undefined {
    // An observable array can change in place, so it keeps the plain search.
    if (isObservableArray(items)) {
      return items.find((item) => item.getId() === uid);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.indexedItems !== items || this.indexedLength !== items.length) {
        this.syncItemIndex(items);
      }

      const entry = this.itemIndex.get(uid);

      if (!entry) {
        // Not in the array the index was made from. An array changed in place under the same length
        // is another array: look again after the index follows it.
        if (attempt === 0 && this.itemIndex.differsFrom(items)) {
          this.syncItemIndex(items);
          continue;
        }

        return undefined;
      }

      const at = this.locate(items, entry.item, entry.index);

      if (at >= 0) {
        entry.index = at;

        return entry.item;
      }

      // The item is gone from an array changed in place: the index is stale.
      this.syncItemIndex(items);
    }

    return items.find((item) => item.getId() === uid);
  }

  // The items that the row customization does not disable, kept for the same items and customization.
  // A computed, so that what the customization reads still updates it.
  private enabledItemsMemo?: {
    items: Item[];
    customizeTableRowProps: ItemListLayoutContentProps<Item, PreLoadStores>["customizeTableRowProps"];
    value: IComputedValue<Item[]>;
  };

  private getEnabledItems(
    items: Item[],
    customizeTableRowProps: ItemListLayoutContentProps<Item, PreLoadStores>["customizeTableRowProps"],
  ): Item[] {
    // A customization that says it never disables a row leaves every item enabled: there is nothing to ask of each.
    if (customizeTableRowProps && rowsCannotBeDisabled in customizeTableRowProps) {
      return items;
    }

    const memo = this.enabledItemsMemo;

    if (!memo || memo.items !== items || memo.customizeTableRowProps !== customizeTableRowProps) {
      this.enabledItemsMemo = {
        items,
        customizeTableRowProps,
        value: computed(() => items.filter((item) => !customizeTableRowProps?.(item).disabled)),
      };
    }

    return this.enabledItemsMemo!.value.get();
  }

  /** Whether a row of these items is open. Walks the open rows, which are few, not the items. */
  private hasOpenRowIn(expandedRows: ExpandedRows, items: Item[]) {
    return expandedRows.hasOpen && expandedRows.openIds.some((id) => this.findItemById(items, id) !== undefined);
  }

  // One <Observer> per row, kept while the row is on screen, with the computed that finds its item.
  // The row is asked for again whenever the list gets another array of items; handing back the same
  // element lets React leave its content alone, and the computed tells the observer only when the
  // row's own item is another object. Whatever else a row shows (selection, details, columns) is
  // read by the observer, which follows it.
  private readonly rowCache = new Map<
    string,
    { element: React.ReactElement; item: IComputedValue<Item | undefined> }
  >();

  getRow(uid: string) {
    let entry = this.rowCache.get(uid);

    if (!entry) {
      // Only the rows on screen are in the cache; a list that was scrolled through starts over.
      if (this.rowCache.size >= rowCacheLimit) {
        this.rowCache.clear();
      }

      // observableProps, not this.props: the observer is its own derivation.
      const item = computed(() => this.findItemById(this.observableProps.getItems(), uid));

      entry = {
        item,
        element: (
          <Observer>
            {() => {
              const found = item.get();

              if (!found) return null;

              return this.getTableRow(found);
            }}
          </Observer>
        ),
      };
      this.rowCache.set(uid, entry);
    }

    return <div key={uid}>{entry.element}</div>;
  }

  removeItemsDialog(selectedItems: Item[]) {
    const { customizeRemoveDialog, store, openConfirmDialog } = this.props;
    const visibleMaxNamesCount = 5;
    const selectedNames = selectedItems
      .map((ns) => ns.getName())
      .slice(0, visibleMaxNamesCount)
      .join(", ");
    const { message: customMessage, ...dialogCustomProps } = customizeRemoveDialog?.(selectedItems) ?? {};
    const selectedCount = selectedItems.length;
    const tailCount = selectedCount > visibleMaxNamesCount ? selectedCount - visibleMaxNamesCount : 0;
    const tail =
      tailCount > 0 ? (
        <>
          {", and "}
          <b>{tailCount}</b>
          {" more"}
        </>
      ) : null;
    const message =
      selectedCount <= 1 ? (
        <p>
          {"Remove item "}
          <b>{selectedNames}</b>?
        </p>
      ) : (
        <p>
          {"Remove "}
          <b>{selectedCount}</b>
          {" items "}
          <b>{selectedNames}</b>
          {tail}?
        </p>
      );
    const { removeSelectedItems, removeItems } = store;
    // The dialog stays open while the items are removed: Cancel then stops before the next one.
    const cancellation = new AbortController();
    // It must not go on asking whether to remove them, least of all after a question about a lock.
    const isRemoving = observable.box(false);
    const onConfirm =
      typeof removeItems === "function"
        ? () => removeItems.apply(store, [selectedItems, cancellation.signal])
        : typeof removeSelectedItems === "function"
          ? () => removeSelectedItems.apply(store, [cancellation.signal])
          : noop;

    openConfirmDialog({
      ok: () => {
        runInAction(() => isRemoving.set(true));

        return onConfirm();
      },
      cancel: () => cancellation.abort(),
      labelOk: "Remove",
      message: (
        <Observer>
          {() =>
            isRemoving.get() ? (
              <p>
                {"Removing "}
                <b>{selectedCount === 1 ? selectedNames : selectedCount}</b>
                {selectedCount === 1 ? "…" : " items…"}
              </p>
            ) : (
              <>{customMessage ?? message}</>
            )
          }
        </Observer>
      ),
      ...dialogCustomProps,
    });
  }

  renderNoItems() {
    if (this.failedToLoad) {
      return <NoItems>{this.props.failedToLoadMessage}</NoItems>;
    }

    if (!this.props.getIsReady()) {
      return <Spinner center data-testid={this.props.spinnerTestId} />;
    }

    if (this.props.getFilters().length > 0 || this.props.getHasAdvancedSearchFilter?.()) {
      return (
        <NoItems>
          No items found.
          <p>
            <a
              onClick={() => {
                this.props.pageFiltersStore.reset();
                this.props.resetAdvancedSearch?.();
              }}
              className="contrast"
            >
              Reset filters?
            </a>
          </p>
        </NoItems>
      );
    }

    return <NoItems />;
  }

  renderItems() {
    if (this.props.virtual) {
      return null;
    }

    return this.props.getItems().map((item) => this.getRow(item.getId()));
  }

  renderTableHeader(hasSelection: boolean) {
    const { customizeTableRowProps, renderTableHeader, isSelectable, isConfigurable, store, tableId } = this.props;

    if (!renderTableHeader) {
      return null;
    }

    const { getItems } = this.props;

    const expandedRows = this.expandedRows;

    return (
      <TableHead showTopLine nowrap>
        {expandedRows && (
          <TableCell className={styles.toggleCell}>
            {expandedRows.openIds.length > 0 && (
              <Icon
                material="unfold_less"
                tooltip="Close all details. The order of the list holds while details are open."
                data-testid="inline-details-close-all"
                onClick={() => expandedRows.closeAll()}
              />
            )}
          </TableCell>
        )}
        {isSelectable && (
          <Observer>
            {() => {
              // The enabled items are worked out only while some row is ticked, or on a click.
              const enabledItems = () => this.getEnabledItems(getItems(), customizeTableRowProps);

              return (
                <TableCell
                  checkbox
                  isChecked={hasSelection && store.isSelectedAll(enabledItems())}
                  onClick={prevDefault(() => store.toggleSelectionAll(enabledItems()))}
                />
              );
            }}
          </Observer>
        )}
        {renderTableHeader.filter(isDefined).map(
          (cellProps, index) =>
            this.showColumn(cellProps) && (
              <TableCell
                key={cellProps.id ?? index}
                onResizeStart={cellProps.id ? (event) => this.handleResizeStart(cellProps.id!, event) : undefined}
                onResizeReset={cellProps.id ? () => this.handleResizeFit(cellProps.id!) : undefined}
                {...cellProps}
                resizable={cellProps.id !== "logs" && !!cellProps.id}
                style={{
                  ...cellProps.style,
                  flex: this.columnFlex(cellProps, cellProps.style?.flex),
                }}
              />
            ),
        )}
        <TableCell className="menu">
          {isConfigurable && tableId ? this.renderColumnVisibilityMenu(tableId) : undefined}
        </TableCell>
        {expandedRows && <TableCell className={styles.drawerCell} />}
      </TableHead>
    );
  }

  render() {
    const {
      store,
      hasDetailsView,
      isSelectable,
      addRemoveButtons = {},
      virtual,
      sortingCallbacks,
      detailsItem,
      className,
      tableProps = {},
      tableId,
      getItems,
      getIsReady,
      activeTheme,
    } = this.props;
    // Until the list has loaded, the store may hold the open object alone, and the list scrolls to
    // the selected item only once, so it would stay at the index the object had in that list.
    const selectedItemId = getIsReady() ? detailsItem?.getId() : undefined;
    const classNames = cssNames(className, "grow", "shrink-0", "basis-0", activeTheme.get().type);
    const items = getItems();
    const selectedItems = store.pickOnlySelected(items);
    const expandedRows = this.expandedRows;

    return (
      <div className="items grow shrink-0 basis-0 flex flex-col" ref={this.tableRef}>
        {this.resizeGuideX !== null && (
          <div
            ref={this.resizeGuideRef}
            className="resize-guide"
            style={{ right: `calc(100% - ${this.resizeGuideX}px)` }}
          />
        )}
        <Table
          tableId={tableId}
          virtual={virtual}
          selectable={hasDetailsView}
          sortable={sortingCallbacks}
          getTableRow={this.getRow}
          // Each row is an <Observer> of its own (see getRow): the list has nothing to track.
          trackRowObservables={false}
          renderRow={virtual ? undefined : this.renderRow}
          items={items}
          selectedItemId={selectedItemId}
          noItems={this.renderNoItems()}
          className={classNames}
          {...tableProps}
          // An open row makes room for its details, and keeps its place while any is open.
          extraRowHeights={expandedRows ? () => expandedRows.extraHeights.get() : tableProps.extraRowHeights}
          holdOrder={expandedRows ? this.hasOpenRowIn(expandedRows, items) : undefined}
        >
          {this.renderTableHeader(selectedItems.length > 0)}
          {this.renderItems()}
        </Table>

        <Observer>
          {() => (
            <AddRemoveButtons
              onRemove={
                // The selection is kept in the store, which other lists of the same kind share, so only a
                // list that offers a selection offers to remove the selected items.
                isSelectable && (store.removeItems || store.removeSelectedItems) && selectedItems.length > 0
                  ? () => this.removeItemsDialog(selectedItems)
                  : undefined
              }
              removeTooltip={`Remove selected items (${selectedItems.length})`}
              {...addRemoveButtons}
            />
          )}
        </Observer>
      </div>
    );
  }

  showColumn({ id: columnId, showWithColumn }: TableCellProps): boolean {
    const { tableId, isConfigurable } = this.props;

    return (
      (!isConfigurable || !tableId || !this.props.isTableColumnHidden(tableId, columnId, showWithColumn)) &&
      !(columnId && this.hiddenForSpace.has(columnId))
    );
  }

  /** Whether the user's own setting shows a column, whatever the room is. */
  private isShownByUser({ id: columnId, showWithColumn }: TableCellProps): boolean {
    const { tableId, isConfigurable } = this.props;

    return !isConfigurable || !tableId || !this.props.isTableColumnHidden(tableId, columnId, showWithColumn);
  }

  renderColumnVisibilityMenu(tableId: string) {
    const { renderTableHeader = [] } = this.props;

    const hiddenForSpace = this.hiddenForSpace;

    return (
      <MenuActions
        id="menu-actions-for-item-object-list-content"
        className="ItemListLayoutVisibilityMenu"
        triggerIcon={
          hiddenForSpace.size > 0
            ? {
                material: "more_vert",
                className: "hasColumnsHiddenForSpace",
                tooltip: `${hiddenForSpace.size} ${hiddenForSpace.size === 1 ? "column is" : "columns are"} hidden: not enough width`,
              }
            : undefined
        }
        toolbar={false}
        autoCloseOnSelect={false}
      >
        {renderTableHeader
          .filter(isDefined)
          .filter((props): props is TableCellProps & { id: string } => !!props.id)
          .filter((props) => !props.showWithColumn)
          .map((cellProps) => (
            <MenuItem key={cellProps.id} className="input">
              <Checkbox
                label={
                  hiddenForSpace.has(cellProps.id) && this.isShownByUser(cellProps) ? (
                    <>
                      {cellProps.title ?? `<${cellProps.className}>`}
                      <span className="hiddenForSpace"> (not enough width)</span>
                    </>
                  ) : (
                    (cellProps.title ?? `<${cellProps.className}>`)
                  )
                }
                value={this.isShownByUser(cellProps)}
                onChange={() => this.props.toggleTableColumnVisibility(tableId, cellProps.id)}
              />
            </MenuItem>
          ))}
      </MenuActions>
    );
  }
}

export const ItemListLayoutContent = withInjectables<Dependencies, ItemListLayoutContentProps<ItemObject, boolean>>(
  NonInjectedItemListLayoutContent,
  {
    getProps: (di, props) => ({
      ...props,
      activeTheme: di.inject(activeThemeInjectable),
      pageFiltersStore: di.inject(pageFiltersStoreInjectable),
      openConfirmDialog: di.inject(openConfirmDialogInjectable),
      toggleTableColumnVisibility: di.inject(toggleTableColumnVisibilityInjectable),
      isTableColumnHidden: di.inject(isTableColumnHiddenInjectable),
      columnResizeStorage: di.inject(columnResizeStorageInjectable),
      getExpandedRows: (tableId) => di.inject(expandedRowsInjectable, tableId),
    }),
  },
) as <Item extends ItemObject, PreLoadStores extends boolean>(
  props: ItemListLayoutContentProps<Item, PreLoadStores>,
) => React.ReactElement;
