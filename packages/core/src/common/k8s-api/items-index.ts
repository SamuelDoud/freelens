/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { computed, Reaction } from "mobx";

/**
 * An index of the items of a store: built by the first lookup after a change
 * of the items, and dropped by the next change.
 *
 * It is a computed, so a lookup in a derivation observes the items. A computed
 * that is kept alive for the lookups outside a derivation, or that one of those
 * has evaluated, keeps the outdated value as well until the next lookup: every
 * object of a list that another one has replaced stays in memory, for as long
 * as no view makes that lookup again.
 */
export const createItemsIndex = <Item, Index>(
  getItems: () => readonly Item[],
  build: (items: readonly Item[]) => Index,
): { get: () => Index } => {
  const index = computed(() => build(getItems()));
  let keeper: Reaction | undefined;

  const keepUntilItemsChange = () => {
    const reaction = new Reaction("ItemsIndex", () => {
      reaction.dispose();
      keeper = undefined;
    });

    keeper = reaction;
    reaction.track(() => {
      // Observed directly too: a reaction that observes nothing but a computed
      // computes it again to find out whether it has changed.
      void getItems().length;
      index.get();
    });
  };

  return {
    get: () => {
      if (!keeper) {
        keepUntilItemsChange();
      }

      return index.get();
    },
  };
};
