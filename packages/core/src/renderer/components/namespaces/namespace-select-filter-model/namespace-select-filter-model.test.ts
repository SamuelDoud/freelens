/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import {
  maxListedOptions,
  moreNamespacesInfo,
  namespaceSelectFilterModelFor,
  selectAllNamespaces,
} from "./namespace-select-filter-model";

import type { ClusterContext } from "../../../cluster-frame-context/cluster-frame-context";
import type { NamespaceStore } from "../store";
import type { NamespaceSelectFilterOption } from "./namespace-select-filter-model";

describe("namespaceSelectFilterModelFor", () => {
  it("does not reorder the namespaces of the cluster context when it lists the options", () => {
    const allNamespaces = ["a", "b", "c"];
    const context = {
      allNamespaces,
      contextNamespaces: ["c"],
      hasSelectedAll: false,
    } as unknown as ClusterContext;
    const model = namespaceSelectFilterModelFor({
      context,
      namespaceStore: {} as NamespaceStore,
      isSelectionModifierKey: () => false,
    });

    // The selected namespace goes first in the options, not in the context's own list.
    expect(model.options.get().map(({ id }) => id)).toEqual(["all-namespaces", "c", "a", "b"]);
    expect(allNamespaces).toEqual(["a", "b", "c"]);
  });

  describe("with 5,000 namespaces", () => {
    const names = Array.from({ length: 5000 }, (_, index) => `team-${String(index).padStart(4, "0")}`);
    const modelOf = (selected: string[], onSelect = vi.fn()) => {
      const contextNamespaces = vi.fn(() => selected);
      const context = {
        allNamespaces: names,
        get contextNamespaces() {
          return contextNamespaces();
        },
      } as unknown as ClusterContext;
      const model = namespaceSelectFilterModelFor({
        context,
        namespaceStore: { selectSingle: onSelect } as unknown as NamespaceStore,
        isSelectionModifierKey: () => false,
      });

      return { model, contextNamespaces, onSelect };
    };

    it("isOptionSelected over 5,000 options reads the selection once", () => {
      const { model, contextNamespaces } = modelOf(["team-0042"]);

      for (const option of [
        ...names.map((name) => ({ value: name, label: name })),
        { value: selectAllNamespaces, label: "all" },
      ] as NamespaceSelectFilterOption[]) {
        model.isOptionSelected(option);
      }

      expect(contextNamespaces.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("offers at most 200 matches and says how many more", () => {
      const { model } = modelOf([]);
      const options = model.options.get();

      expect(options).toHaveLength(1 + maxListedOptions + 1);
      expect(options.at(-1)).toMatchObject({ value: moreNamespacesInfo, label: "4,800 more: type to narrow" });
    });

    it("lists the namespaces that contain what is typed, in any case", () => {
      const { model } = modelOf([]);

      model.onInputChange("TEAM-004");

      const ids = model.options.get().map(({ id }) => id);

      expect(ids).toEqual(names.slice(40, 50).map((name) => name));
      expect(ids).not.toContain("all-namespaces");
    });

    it("lists the selected ones first", () => {
      const { model } = modelOf(["team-4999"]);

      expect(model.options.get()[1].id).toBe("team-4999");
    });

    it("the info row cannot be selected", () => {
      const { model, onSelect } = modelOf([]);
      const info = model.options.get().at(-1)!;

      expect(info.isDisabled).toBe(true);
      expect(model.isOptionSelected(info)).toBe(false);

      model.onChange([], { action: "select-option", option: info, name: undefined });

      expect(onSelect).not.toHaveBeenCalled();
    });
  });
});
