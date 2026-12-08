/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import createStorageInjectable from "../../../../renderer/utils/create-storage/create-storage.injectable";
import { isCombinedKindId } from "../../common/combined-protocol";

import type { NameSelectionStorage } from "../../../../renderer/components/namespaces/name-selection";
import type { CombinedKindId } from "../../common/combined-protocol";

interface StoredFilters {
  kind?: string;
  clusters?: string[];
  namespaces?: string[];
}

/** What a Combined multiview remembers: the kind it lists and what its Cluster and Namespace filters select. */
export interface CombinedFilters {
  kind: () => CombinedKindId;
  setKind: (kind: CombinedKindId) => void;
  clusters: NameSelectionStorage;
  namespaces: NameSelectionStorage;
}

export type GetCombinedFilters = (multiviewId: string) => CombinedFilters;

const combinedFiltersInjectable = getInjectable({
  id: "multiview-combined-filters",
  instantiate: (di): GetCombinedFilters => {
    const storage = di.inject(createStorageInjectable)<Record<string, StoredFilters>>("multiview_combined_filters", {});

    return (multiviewId) => {
      const stored = (): StoredFilters => storage.get()[multiviewId] ?? {};
      const update = (change: StoredFilters) => storage.merge({ [multiviewId]: { ...stored(), ...change } });
      const names = (key: "clusters" | "namespaces"): NameSelectionStorage => ({
        get: () => stored()[key] ?? [],
        set: (values) => update({ [key]: values }),
      });

      return {
        kind: () => {
          const kind = stored().kind;

          return isCombinedKindId(kind) ? kind : "pods";
        },
        setKind: (kind) => update({ kind }),
        clusters: names("clusters"),
        namespaces: names("namespaces"),
      };
    };
  },
});

export default combinedFiltersInjectable;
