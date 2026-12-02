/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isCheckFileName } from "../common/local-checks-channels";

import type { LocalCheckFile, LocalCheckFiles } from "../common/local-checks-channels";

export interface LocalChecksDependencies {
  readonly directory: string;
  readonly join: (...parts: string[]) => string;
  readonly ensureDirectory: (path: string) => Promise<void>;
  readonly readDirectory: (path: string) => Promise<string[]>;
  readonly readFile: (path: string) => Promise<string>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  readonly remove: (path: string) => Promise<void>;
  readonly openPath: (path: string) => Promise<unknown>;
}

const checkedName = (file: string) => {
  if (!isCheckFileName(file)) {
    throw new Error(`Not a name of a checks file: ${JSON.stringify(file)}`);
  }

  return file;
};

/** What the main process does for the checks folder. A file name never leaves the folder. */
export const localChecksHandlers = (dependencies: LocalChecksDependencies) => ({
  list: async (): Promise<LocalCheckFiles> => {
    await dependencies.ensureDirectory(dependencies.directory);

    const names = (await dependencies.readDirectory(dependencies.directory)).filter(isCheckFileName).sort();
    const files = await Promise.all(
      names.map(
        async (file): Promise<LocalCheckFile> => ({
          file,
          text: await dependencies.readFile(dependencies.join(dependencies.directory, file)),
        }),
      ),
    );

    return { directory: dependencies.directory, files };
  },
  save: async ({ file, text }: LocalCheckFile) => {
    await dependencies.ensureDirectory(dependencies.directory);
    await dependencies.writeFile(dependencies.join(dependencies.directory, checkedName(file)), text);

    return { file };
  },
  delete: async ({ file }: { readonly file: string }) => {
    await dependencies.remove(dependencies.join(dependencies.directory, checkedName(file)));
  },
  open: async () => {
    await dependencies.ensureDirectory(dependencies.directory);
    await dependencies.openPath(dependencies.directory);
  },
});
