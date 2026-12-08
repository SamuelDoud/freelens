/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./namespace-select.scss";

import { cssNames } from "@freelensapp/utilities";
import { Select } from "../select";
import { NamespaceOptionLabel } from "./namespace-option-label";

export interface NamespaceNameSelectProps {
  id: string;
  /** The namespaces offered. */
  names: readonly string[];
  value: string | null | undefined;
  onChange: (name: string | undefined) => void;
  placeholder?: string;
  className?: string;
  isDisabled?: boolean;
}

/** The namespace select over namespaces the view supplies; it reads as the one that lists the cluster's. */
export const NamespaceNameSelect = ({
  id,
  names,
  value,
  onChange,
  placeholder = "Namespace",
  className,
  isDisabled,
}: NamespaceNameSelectProps) => (
  <Select
    id={id}
    className={cssNames("NamespaceSelect", className)}
    menuClass="NamespaceSelectMenu"
    placeholder={placeholder}
    isDisabled={isDisabled}
    options={names.map((name) => ({ value: name, label: name }))}
    value={value || null}
    formatOptionLabel={(option, { context }) => (
      <NamespaceOptionLabel name={option.value} selected={context === "menu" && option.value === value} />
    )}
    onChange={(option) => onChange(option?.value)}
  />
);
