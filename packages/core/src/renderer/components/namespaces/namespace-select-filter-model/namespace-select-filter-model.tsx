/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { observableCrate } from "@freelensapp/utilities";
import { action, compareStructural, computed, observable } from "mobx";
import React from "react";

import type { IComputedValue } from "mobx";
import type { ActionMeta, MultiValue } from "react-select";

import type { ClusterContext } from "../../../cluster-frame-context/cluster-frame-context";
import type { SelectOption } from "../../select";
import type { NamespaceStore } from "../store";
import type { IsSelectionModifierKey } from "./is-selection-modifier-key.injectable";

/** What the model selects in: the namespace store, or anything else that selects names the same way. */
export type NamespaceSelection = Pick<
  NamespaceStore,
  "selectAll" | "selectSingle" | "toggleSingle" | "areAllSelectedImplicitly"
>;

/** How the options read, for a filter of other names than namespaces. */
export interface SelectFilterPresentation {
  readonly allLabel: string;
  readonly icon: string;
  readonly labelOf: (name: string) => string;
  readonly testIdPrefix: string;
}

const namespacePresentation: SelectFilterPresentation = {
  allLabel: "All Namespaces",
  icon: "layers",
  labelOf: (name) => name,
  testIdPrefix: "namespace-select-filter-option",
};

interface Dependencies {
  context: Pick<ClusterContext, "contextNamespaces" | "allNamespaces">;
  namespaceStore: NamespaceSelection;
  isSelectionModifierKey: IsSelectionModifierKey;
  presentation?: SelectFilterPresentation;
}

export const selectAllNamespaces = Symbol("all-namespaces-selected");
export const moreNamespacesInfo = Symbol("more-namespaces-info");

export type SelectAllNamespaces = typeof selectAllNamespaces;
export type NamespaceSelectFilterValue = string | SelectAllNamespaces | typeof moreNamespacesInfo;
export type NamespaceSelectFilterOption = SelectOption<NamespaceSelectFilterValue>;

/** How many matches the menu lists: a thousand rows is a freeze on every keystroke, and no list to read. */
export const maxListedOptions = 200;

export interface NamespaceSelectFilterModel {
  readonly options: IComputedValue<readonly NamespaceSelectFilterOption[]>;
  readonly menu: {
    open: () => void;
    close: () => void;
    readonly isOpen: IComputedValue<boolean>;
  };
  onChange: (
    newValue: MultiValue<NamespaceSelectFilterOption>,
    actionMeta: ActionMeta<NamespaceSelectFilterOption>,
  ) => void;
  /** What is typed in the filter; the options are the namespaces that contain it. */
  readonly inputValue: IComputedValue<string>;
  onInputChange: (value: string) => void;
  onClick: () => void;
  onKeyDown: React.KeyboardEventHandler;
  onKeyUp: React.KeyboardEventHandler;
  reset: () => void;
  isOptionSelected: (option: NamespaceSelectFilterOption) => boolean;
  formatOptionLabel: (option: NamespaceSelectFilterOption) => React.JSX.Element;
}

enum SelectMenuState {
  Close = "close",
  Open = "open",
}

export function namespaceSelectFilterModelFor(dependencies: Dependencies): NamespaceSelectFilterModel {
  const { isSelectionModifierKey, namespaceStore, context, presentation = namespacePresentation } = dependencies;

  let didToggle = false;
  let isSelectionModifierPressed = false;
  const menuState = observableCrate(SelectMenuState.Close, [
    {
      from: SelectMenuState.Close,
      to: SelectMenuState.Open,
      onTransition: () => {
        optionsSortingSelected.replace(selectedNames.get());
        didToggle = false;
      },
    },
  ]);
  // react-select asks about every option on every render, and outside a reaction a computed is
  // worked out again for each of those asks
  const selectedNames = computed(() => new Set(context.contextNamespaces), {
    equals: compareStructural,
    keepAlive: true,
  });
  const typed = observable.box("");
  const optionsSortingSelected = observable.set(selectedNames.get());
  const sortNamespacesByIfTheyHaveBeenSelected = (left: string, right: string) => {
    const isLeftSelected = optionsSortingSelected.has(left);
    const isRightSelected = optionsSortingSelected.has(right);

    if (isLeftSelected === isRightSelected) {
      return 0;
    }

    return isRightSelected ? 1 : -1;
  };
  const sortedNamespaces = computed(() => {
    const names = [...context.allNamespaces].sort(sortNamespacesByIfTheyHaveBeenSelected);

    return names.map((name) => ({ name, lowered: name.toLowerCase() }));
  });
  const options = computed((): readonly NamespaceSelectFilterOption[] => {
    const needle = typed.get().trim().toLowerCase();
    const matches = needle
      ? sortedNamespaces.get().filter(({ lowered }) => lowered.includes(needle))
      : sortedNamespaces.get();
    const all: NamespaceSelectFilterOption[] =
      !needle || presentation.allLabel.toLowerCase().includes(needle)
        ? [{ value: selectAllNamespaces, label: presentation.allLabel, id: "all-namespaces" }]
        : [];
    const listed: NamespaceSelectFilterOption[] = matches.slice(0, maxListedOptions).map(({ name }) => ({
      value: name,
      label: presentation.labelOf(name),
      id: name,
    }));
    const hidden = matches.length - listed.length;

    const more: NamespaceSelectFilterOption[] =
      hidden > 0
        ? [
            {
              value: moreNamespacesInfo,
              label: `${hidden.toLocaleString()} more: type to narrow`,
              id: "more-namespaces",
              isDisabled: true,
            },
          ]
        : [];

    return [...all, ...listed, ...more];
  });
  const menuIsOpen = computed(() => menuState.get() === SelectMenuState.Open);
  const isOptionSelected: NamespaceSelectFilterModel["isOptionSelected"] = (option) => {
    if (option.value === selectAllNamespaces || option.value === moreNamespacesInfo) {
      return false;
    }

    return selectedNames.get().has(option.value);
  };

  const model: NamespaceSelectFilterModel = {
    options,
    inputValue: computed(() => typed.get()),
    onInputChange: action((value) => typed.set(value)),
    menu: {
      close: action(() => {
        menuState.set(SelectMenuState.Close);
      }),
      open: action(() => {
        menuState.set(SelectMenuState.Open);
      }),
      isOpen: menuIsOpen,
    },
    onChange: (_, action) => {
      switch (action.action) {
        case "clear":
          namespaceStore.selectAll();
          break;
        case "deselect-option":
        case "select-option":
          if (action.option && action.option.value !== moreNamespacesInfo) {
            didToggle = true;

            if (action.option.value === selectAllNamespaces) {
              namespaceStore.selectAll();
            } else if (isSelectionModifierPressed && !namespaceStore.areAllSelectedImplicitly) {
              namespaceStore.toggleSingle(action.option.value);
            } else {
              namespaceStore.selectSingle(action.option.value);
            }
          }
          break;
      }
    },
    onClick: () => {
      if (!menuIsOpen.get()) {
        model.menu.open();
      } else if (!isSelectionModifierPressed) {
        model.menu.close();
      }
    },
    onKeyDown: (event) => {
      if (isSelectionModifierKey(event)) {
        isSelectionModifierPressed = true;
      }
    },
    onKeyUp: (event) => {
      if (isSelectionModifierKey(event)) {
        isSelectionModifierPressed = false;

        if (didToggle) {
          model.menu.close();
        }
      }
    },
    reset: action(() => {
      isSelectionModifierPressed = false;
      model.menu.close();
    }),
    isOptionSelected,
    formatOptionLabel: (option) => {
      if (option.value === selectAllNamespaces) {
        return <>{presentation.allLabel}</>;
      }

      if (option.value === moreNamespacesInfo) {
        return <>{option.label}</>;
      }

      return (
        <div className="flex gap-2 items-center">
          <Icon small material={presentation.icon} />
          <span>{presentation.labelOf(option.value as string)}</span>
          {isOptionSelected(option) && (
            <Icon
              small
              material="check"
              className="ml-auto"
              data-testid={`${presentation.testIdPrefix}-${option.value}-selected`}
            />
          )}
        </div>
      );
    },
  };

  return model;
}
