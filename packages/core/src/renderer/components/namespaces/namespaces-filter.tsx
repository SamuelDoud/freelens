/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observable, runInAction } from "mobx";
import { useLayoutEffect, useMemo } from "react";
import { NameSelection } from "./name-selection";
import { SelectionFilter } from "./namespace-select-filter";
import isSelectionModifierKeyInjectable from "./namespace-select-filter-model/is-selection-modifier-key.injectable";
import { namespaceSelectFilterModelFor } from "./namespace-select-filter-model/namespace-select-filter-model";

import type { IsSelectionModifierKey } from "./namespace-select-filter-model/is-selection-modifier-key.injectable";

export interface NamespacesFilterProps {
  id: string;
  testId?: string;
  /** The namespaces the filter offers. */
  names: readonly string[];
  /** The names selected; the owner of the selection keeps them. */
  selected: readonly string[];
  onChange: (selected: string[]) => void;
  /** Nothing selected is all of them, as in the list headers; turn it off where nothing selected means none. */
  emptyMeansAll?: boolean;
  /** Picking a namespace adds it to the selection instead of replacing it. */
  additive?: boolean;
  max?: number;
}

interface Dependencies {
  isSelectionModifierKey: IsSelectionModifierKey;
}

const NonInjectedNamespacesFilter = ({
  id,
  testId = "namespace-select-filter",
  names,
  selected,
  onChange,
  emptyMeansAll = true,
  additive = false,
  max,
  isSelectionModifierKey,
}: NamespacesFilterProps & Dependencies) => {
  const offered = useMemo(() => observable.box<readonly string[]>(names, { deep: false }), []);
  const chosen = useMemo(() => observable.box<readonly string[]>(selected, { deep: false }), []);
  const latest = useMemo(() => ({ onChange }), []);

  latest.onChange = onChange;

  const { selection, model } = useMemo(() => {
    const selection = new NameSelection(
      { get: () => chosen.get(), set: (next) => latest.onChange(next) },
      () => offered.get(),
      { emptyMeansAll, additive, max },
    );
    const model = namespaceSelectFilterModelFor({
      context: selection.context,
      namespaceStore: selection,
      isSelectionModifierKey,
      presentation: {
        allLabel: "All Namespaces",
        icon: "layers",
        labelOf: (name) => name,
        testIdPrefix: "namespace-select-filter-option",
        offersAll: emptyMeansAll,
      },
    });

    return { selection, model };
  }, [emptyMeansAll, additive, max]);

  useLayoutEffect(() => {
    runInAction(() => {
      offered.set(names);
      chosen.set(selected);
    });
  }, [names.join("\u0000"), selected.join("\u0000")]);

  const placeholder = () => {
    if (selection.areAllSelectedImplicitly) {
      return "All namespaces";
    }

    const picked = selection.selected;

    if (picked.length === 0) {
      return "Namespace";
    }

    return `${picked.length === 1 ? "Namespace" : "Namespaces"}: ${picked.join(", ")}`;
  };

  return <SelectionFilter id={id} testId={testId} model={model} placeholder={placeholder} />;
};

/**
 * The namespace filter of the list headers over namespaces the view supplies, such as those of its findings.
 */
export const NamespacesFilter = withInjectables<Dependencies, NamespacesFilterProps>(NonInjectedNamespacesFilter, {
  getProps: (di, props) => ({
    ...props,
    isSelectionModifierKey: di.inject(isSelectionModifierKeyInjectable),
  }),
});
