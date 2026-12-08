/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { action, computed } from "mobx";

import type { NamespaceSelection } from "./namespace-select-filter-model/namespace-select-filter-model";

export interface NameSelectionOptions {
  /** Whether nothing selected means every name. Without it, nothing selected is nothing. */
  readonly emptyMeansAll?: boolean;
  /** Picking a name adds it to the selection, or takes it away, instead of replacing the selection. */
  readonly additive?: boolean;
  /** The most names that can be selected. */
  readonly max?: number;
}

export interface NameSelectionStorage {
  get: () => readonly string[];
  set: (names: string[]) => void;
}

/**
 * A selection of names that works as the namespace store's does: nothing
 * selected means all of them, today's and those that come later; picking one
 * selects it alone, and with the modifier key it is added or taken away.
 */
export class NameSelection implements NamespaceSelection {
  /** In the shape of the context the namespace filter's model reads. */
  readonly context: { readonly contextNamespaces: string[]; readonly allNamespaces: string[] };

  constructor(
    private readonly storage: NameSelectionStorage,
    private readonly all: () => readonly string[],
    private readonly options: NameSelectionOptions = {},
  ) {
    const selection = this;

    this.context = {
      get contextNamespaces() {
        return selection.contextNames;
      },
      get allNamespaces() {
        return [...selection.all()];
      },
    };
  }

  /** What is selected, whether it exists now or not, such as a namespace not reported yet. */
  get stored(): readonly string[] {
    return this.storage.get();
  }

  /** What is selected and still exists. */
  @computed get selected(): string[] {
    const all = new Set(this.all());

    return this.storage.get().filter((name) => all.has(name));
  }

  @computed get areAllSelectedImplicitly(): boolean {
    return this.options.emptyMeansAll !== false && this.selected.length === 0;
  }

  /** The names the views show: the selected ones, or all of them. */
  @computed get contextNames(): string[] {
    return this.areAllSelectedImplicitly ? [...this.all()] : this.selected;
  }

  @action selectAll() {
    this.storage.set([]);
  }

  @action selectSingle(name: string) {
    if (this.options.additive) {
      this.toggleSingle(name);
    } else {
      this.storage.set([name]);
    }
  }

  @action toggleSingle(name: string) {
    const next = new Set(this.contextNames);

    if (next.has(name)) {
      next.delete(name);
    } else if (this.options.max !== undefined && next.size >= this.options.max) {
      return;
    } else {
      next.add(name);
    }

    this.storage.set([...next]);
  }
}
