/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannel } from "@freelensapp/messaging";

/** A file of checks in the user's checks folder. */
export interface LocalCheckFile {
  readonly file: string;
  readonly text: string;
}

export interface LocalCheckFiles {
  /** The folder, to show the user where their checks live. */
  readonly directory: string;
  readonly files: readonly LocalCheckFile[];
}

export const listLocalChecksChannel = getRequestChannel<void, LocalCheckFiles>("cluster-checks:list-local");

export const saveLocalCheckChannel = getRequestChannel<LocalCheckFile, { readonly file: string }>(
  "cluster-checks:save-local",
);

export const deleteLocalCheckChannel = getRequestChannel<{ readonly file: string }, void>(
  "cluster-checks:delete-local",
);

export const openLocalChecksFolderChannel = getRequestChannel<void, void>("cluster-checks:open-local-folder");

/** A file name in the checks folder: a plain name ending in .yaml or .yml, nothing that leaves it. */
export const isCheckFileName = (file: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/.test(file) && !file.includes("..");

/** The file a check of this name is saved to. */
export const checkFileName = (name: string): string => `${name}.yaml`;
