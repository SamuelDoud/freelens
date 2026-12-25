/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it } from "vitest";
import directoryForKubeConfigsInjectable from "../../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { ItemStore } from "../../../../common/item.store";
import isTableColumnHiddenInjectable from "../../../../features/user-preferences/common/is-table-column-hidden.injectable";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import { renderFor } from "../../test-utils/renderFor";
import { ItemListLayoutContent } from "../content";

import type { ItemObject } from "@freelensapp/list-layout";

import type { ItemListLayoutContentProps } from "../content";

class TestStore extends ItemStore<ItemObject> {
  async removeItems() {}
}

const makeItem = (id: string, name = `name-${id}`): ItemObject => ({ getId: () => id, getName: () => name });

describe("<ItemListLayoutContent> renders of the rows", () => {
  const items = observable.box<ItemObject[]>([], { deep: false });
  const hiddenColumns = observable.set<string>();
  let rendered: string[];
  let store: TestStore;
  let list: (props?: Partial<ItemListLayoutContentProps<ItemObject, boolean>>) => React.ReactElement;
  let renderList: () => ReturnType<ReturnType<typeof renderFor>>;

  // The ids of the items whose rows are rendered while the callback runs, one for each render of a row.
  const rowsRenderedBy = (callback: () => void) => {
    rendered = [];
    act(callback);

    return rendered;
  };
  const setItems = (value: ItemObject[]) => runInAction(() => items.set(value));

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(isTableColumnHiddenInjectable, () => (_, columnId) => hiddenColumns.has(columnId ?? ""));

    runInAction(() => hiddenColumns.clear());
    setItems(["a", "b", "c", "d"].map((id) => makeItem(id)));
    store = new TestStore();
    rendered = [];

    const props: ItemListLayoutContentProps<ItemObject, boolean> = {
      tableId: "some-table",
      className: "some-list",
      getItems: () => items.get(),
      getFilters: () => [],
      getIsReady: () => true,
      store: store as ItemListLayoutContentProps<ItemObject, boolean>["store"],
      isSelectable: true,
      isConfigurable: true,
      virtual: true,
      renderTableHeader: [
        { title: "Name", id: "name" },
        { title: "Id", id: "id" },
      ],
      renderTableContents: (item) => {
        rendered.push(item.getId());

        return [item.getName(), item.getId()];
      },
    };

    list = (overrides) => <ItemListLayoutContent {...props} {...overrides} />;
    renderList = () => renderFor(di)(list());
  });

  const texts = (container: Element) =>
    [...container.querySelectorAll(".VirtualList .TableRow")].map((row) => row.textContent);

  it("renders only the row of the item that changed", () => {
    const { container } = renderList();

    expect(rowsRenderedBy(() => setItems(items.get().with(1, makeItem("b", "changed"))))).toEqual(["b"]);
    expect(texts(container)).toEqual(["name-aa", "changedb", "name-cc", "name-dd"]);
  });

  it("renders no row when the array of items is replaced by one with the same items", () => {
    renderList();

    expect(rowsRenderedBy(() => setItems([...items.get()]))).toEqual([]);
  });

  it("renders only the rows of new items, and drops those of the items that are gone", () => {
    const { container } = renderList();
    const [a, b, c, d] = items.get();

    expect(rowsRenderedBy(() => setItems([a, b, d, makeItem("e")]))).toEqual(["d", "e"]);
    expect(texts(container)).toEqual(["name-aa", "name-bb", "name-dd", "name-ee"]);

    act(() => setItems([d, c, b, a]));
    expect(texts(container)).toEqual(["name-dd", "name-cc", "name-bb", "name-aa"]);
  });

  it("renders only the row that is selected", () => {
    const { container } = renderList();

    expect(rowsRenderedBy(() => store.select(items.get()[2]))).toEqual(["c"]);
    expect(
      [...container.querySelectorAll(".VirtualList input")].map((box) => (box as HTMLInputElement).checked),
    ).toEqual([false, false, true, false]);
  });

  it("follows the hidden columns", () => {
    const { container } = renderList();

    act(() => runInAction(() => hiddenColumns.add("id")));

    expect(texts(container)).toEqual(["name-a", "name-b", "name-c", "name-d"]);
  });

  it("follows an observable that renderTableContents() reads, and new props", () => {
    const suffix = observable.box("1");
    const renderTableContents = (item: ItemObject) => [item.getName(), suffix.get()];
    const { container, rerender } = renderList();

    rerender(list({ renderTableContents }));
    expect(texts(container)).toEqual(["name-a1", "name-b1", "name-c1", "name-d1"]);

    act(() => runInAction(() => suffix.set("2")));
    expect(texts(container)).toEqual(["name-a2", "name-b2", "name-c2", "name-d2"]);
  });
});
