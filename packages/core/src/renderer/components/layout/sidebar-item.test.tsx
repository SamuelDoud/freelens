/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { fireEvent } from "@testing-library/react";
import { computed } from "mobx";
import { describe, expect, it } from "vitest";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { renderFor } from "../test-utils/renderFor";
import { childrenShownAtFirst, SidebarItem } from "./sidebar-item";
import sidebarStorageInjectable from "./sidebar-storage/sidebar-storage.injectable";

import type { SidebarItemDeclaration } from "@freelensapp/cluster-sidebar";

const declaration = (id: string, children: SidebarItemDeclaration[] = [], active = false): SidebarItemDeclaration =>
  ({
    id,
    title: id,
    parentId: children.length ? undefined : "group",
    children,
    isActive: computed(() => active),
    isVisible: computed(() => true),
    isHiddenInTree: computed(() => false),
    onClick: () => {},
    getIcon: undefined,
    orderNumber: 1,
  }) as unknown as SidebarItemDeclaration;

describe("a sidebar item with a thousand children", () => {
  const renderGroup = (activeIndex?: number) => {
    const di = getDiForUnitTesting();

    di.inject(sidebarStorageInjectable).merge((draft) => {
      draft.expanded.crds = true;
    });

    const rendered = renderFor(di)(
      <SidebarItem
        item={declaration(
          "crds",
          Array.from({ length: 1000 }, (_, index) => declaration(`crd-${index}`, [], index === activeIndex)),
        )}
      />,
    );

    return rendered;
  };
  const drawn = (container: HTMLElement) => container.querySelectorAll('[data-testid^="crd-"]').length;

  it("draws a hundred of them until asked for the rest", () => {
    const { container, getByTestId } = renderGroup();

    expect(drawn(container)).toBe(childrenShownAtFirst);

    fireEvent.click(getByTestId("show-more-in-crds").querySelector("a") as Element);

    expect(drawn(container)).toBe(1000);
  });

  it("keeps the child that is active in the list wherever it comes", () => {
    const { container } = renderGroup(700);

    expect(drawn(container)).toBe(childrenShownAtFirst + 1);
    expect(container.querySelector('[data-testid="crd-700"]')).not.toBeNull();
  });
});
