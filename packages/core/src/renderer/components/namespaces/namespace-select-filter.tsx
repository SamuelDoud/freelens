/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./namespace-select-filter.scss";

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useMemo } from "react";
import { components } from "react-select";
import { Select } from "../select";
import namespaceSelectFilterModelInjectable from "./namespace-select-filter-model/namespace-select-filter-model.injectable";
import namespaceStoreInjectable from "./store.injectable";

import type { ComponentType } from "react";
import type { PlaceholderProps } from "react-select";

import type {
  NamespaceSelectFilterModel,
  NamespaceSelectFilterOption,
  NamespaceSelectFilterValue,
} from "./namespace-select-filter-model/namespace-select-filter-model";
import type { NamespaceStore } from "./store";

interface NamespaceSelectFilterProps {
  id: string;
}

interface Dependencies {
  model: NamespaceSelectFilterModel;
}

interface SelectionFilterViewProps {
  id: string;
  model: NamespaceSelectFilterModel;
  Placeholder: ComponentType<CustomPlaceholderProps>;
  testId?: string;
}

const SelectionFilterView = observer(
  ({ model, id, Placeholder, testId = "namespace-select-filter" }: SelectionFilterViewProps) => (
    <div
      onKeyUp={model.onKeyUp}
      onKeyDown={model.onKeyDown}
      onClick={model.onClick}
      className="NamespaceSelectFilterParent"
      data-testid={testId}
    >
      <Select<NamespaceSelectFilterValue, NamespaceSelectFilterOption, true>
        id={id}
        isMulti={true}
        isClearable={false}
        menuIsOpen={model.menu.isOpen.get()}
        components={{ Placeholder }}
        closeMenuOnSelect={false}
        controlShouldRenderValue={false}
        onChange={model.onChange}
        onBlur={model.reset}
        formatOptionLabel={model.formatOptionLabel}
        options={model.options.get()}
        inputValue={model.inputValue.get()}
        onInputChange={model.onInputChange}
        filterOption={null}
        className="NamespaceSelect NamespaceSelectFilter"
        menuClass="NamespaceSelectFilterMenu"
        isOptionSelected={model.isOptionSelected}
        hideSelectedOptions={false}
      />
    </div>
  ),
);

const NonInjectedNamespaceSelectFilter = ({ model, id }: Dependencies & NamespaceSelectFilterProps) => (
  <SelectionFilterView id={id} model={model} Placeholder={Placeholder} />
);

export interface SelectionFilterProps {
  id: string;
  model: NamespaceSelectFilterModel;
  /** What the closed filter says it shows. */
  placeholder: () => string;
  testId: string;
}

/**
 * A filter that works as the namespace filter does, over other names: a model
 * made with `namespaceSelectFilterModelFor` decides what it offers and selects.
 */
export const SelectionFilter = ({ id, model, placeholder, testId }: SelectionFilterProps) => {
  const Placeholder = useMemo(
    () =>
      observer((props: CustomPlaceholderProps) => (
        <components.Placeholder {...props}>{placeholder()}</components.Placeholder>
      )),
    [placeholder],
  );

  return <SelectionFilterView id={id} model={model} Placeholder={Placeholder} testId={testId} />;
};

export const NamespaceSelectFilter = withInjectables<Dependencies, NamespaceSelectFilterProps>(
  NonInjectedNamespaceSelectFilter,
  {
    getProps: (di, props) => ({
      model: di.inject(namespaceSelectFilterModelInjectable),
      ...props,
    }),
  },
);

export interface CustomPlaceholderProps extends PlaceholderProps<NamespaceSelectFilterOption, true> {}

interface PlaceholderDependencies {
  namespaceStore: NamespaceStore;
}

const NonInjectedPlaceholder = observer(
  ({ namespaceStore, ...props }: CustomPlaceholderProps & PlaceholderDependencies) => {
    const getPlaceholder = () => {
      const namespaces = namespaceStore.contextNamespaces;

      if (namespaceStore.areAllSelectedImplicitly || namespaces.length === 0) {
        return "All namespaces";
      }

      const prefix = namespaces.length === 1 ? "Namespace" : "Namespaces";

      return `${prefix}: ${namespaces.join(", ")}`;
    };

    return <components.Placeholder {...props}>{getPlaceholder()}</components.Placeholder>;
  },
);

const Placeholder = withInjectables<PlaceholderDependencies, CustomPlaceholderProps>(NonInjectedPlaceholder, {
  getProps: (di, props) => ({
    namespaceStore: di.inject(namespaceStoreInjectable),
    ...props,
  }),
});
