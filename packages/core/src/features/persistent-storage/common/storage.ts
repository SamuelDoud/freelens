/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { Options } from "conf";
import type { IEqualsComparer } from "mobx";

import type { Migrations } from "./migrations.injectable";

export interface PersistentStorage {
  /**
   * This method does the initial synchronous load from disk and then starts writing the state
   * back to disk whenever it changes.
   *
   * Calling it again stops the syncing started by the previous call first, so
   * a storage never syncs more than once.
   */
  loadAndStartSyncing: () => void;

  /**
   * Stops the syncing started by {@link PersistentStorage.loadAndStartSyncing}:
   * the state is no longer written to disk, sent to the other process, or
   * updated from it. Does nothing when the storage is not syncing.
   */
  stopSyncing: () => void;
}

/** The JSON type a top-level key of a store holds. */
export type StoredValueType = "object" | "array" | "string" | "number" | "boolean";

export interface PersistentStorageParams<T extends object = any>
  extends Omit<Options<T & Record<string, unknown>>, "defaults" | "migrations"> {
  /**
   * The model used when there is no stored one yet.
   *
   * Typed as the model itself rather than as conf's `T & Record<string,
   * unknown>`, so that a model declared as an `interface`, which has no
   * implicit index signature, is accepted. It is widened where it reaches conf.
   */
  readonly defaults?: Readonly<T>;
  readonly syncOptions?: {
    readonly fireImmediately?: boolean;
    equals?: IEqualsComparer<T>;
  };
  readonly configName: string;

  /**
   * The type of the top-level keys the store reads. A file that holds one of
   * them with another type is set aside like an unreadable one, because the
   * store cannot use it and its first write would overwrite it. A key that is
   * missing or null is fine. Only for the stores of the application: an
   * extension store keeps the failure behavior of `conf`.
   */
  readonly storedTypes?: Readonly<Partial<Record<keyof T & string, StoredValueType>>>;
  readonly migrations?: Migrations;

  /**
   * fromStore is called internally when a child class syncs with the file
   * system.
   *
   * Note: This function **must** be synchronous.
   *
   * @param data the parsed information read from the stored JSON file
   */
  fromStore(data: Partial<T>): void;

  /**
   * toJSON is called when syncing the store to the filesystem. It should
   * produce a JSON serializable object representation of the current state.
   *
   * It is recommended that a round trip is valid. Namely, calling
   * `this.fromStore(this.toJSON())` shouldn't change the state.
   */
  toJSON(): T;
}
