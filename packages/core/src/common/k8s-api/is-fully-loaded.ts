/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export interface PossiblyLoadedStore {
  readonly isLoaded: boolean;
  /** See `KubeObjectStore.isLoadedInPart` */
  readonly isLoadedInPart?: boolean;
}

/**
 * Whether a store holds all the selected namespaces, for a reader that takes an object the store
 * does not have for one that does not exist. `isLoaded` alone is true too when only the namespace
 * of an object whose details were opened has been loaded.
 */
export const isFullyLoaded = (store: PossiblyLoadedStore) => store.isLoaded && !store.isLoadedInPart;
