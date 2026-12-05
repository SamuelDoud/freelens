/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomBytes } from "node:crypto";
import { chmod, lstat, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Whether a real path is the root or inside it. Names with a colon (an NTFS data stream on Windows) are not. */
export function insideRoot(realRoot: string, realPath: string): boolean {
  const path = relative(realRoot, realPath);
  const parts = path.split(sep);

  return !isAbsolute(path) && parts[0] !== ".." && !parts.some((part) => part.includes(":"));
}

/** The real path of the root, or its plain path when it does not exist yet. */
export const realRootOf = async (root: string) => realpath(root).catch(() => resolve(root));

/** The real path of a file or folder when it is inside the root; undefined when it is not or does not exist. */
export async function realPathInside(realRoot: string, path: string): Promise<string | undefined> {
  const real = await realpath(path).catch(() => undefined);

  return real !== undefined && insideRoot(realRoot, real) ? real : undefined;
}

export const isLink = async (path: string) => (await lstat(path).catch(() => undefined))?.isSymbolicLink() === true;

/** Throws when the path is a link: Freelens saves nothing through one. */
export async function refuseLink(path: string, what: string): Promise<void> {
  if (await isLink(path)) {
    throw new Error(`${what} is a link; Freelens does not save through links.`);
  }
}

/** Throws unless the path is a real folder or does not exist. */
export async function refuseLinkedFolder(path: string, what: string): Promise<void> {
  const info = await lstat(path).catch(() => undefined);

  if (info && (info.isSymbolicLink() || !info.isDirectory())) {
    throw new Error(
      `${what} is ${info.isSymbolicLink() ? "a link" : "not a folder"}; Freelens does not save through links.`,
    );
  }
}

const retryable = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Writes a file by a hidden temporary file and a rename, so that a link at the target is never
 * written through (it is refused) and a reader never sees half a file. The mode of the file stays.
 */
export async function writeFileAtomic(path: string, data: string | Buffer, what = basename(path)): Promise<void> {
  const existing = await lstat(path).catch(() => undefined);

  if (existing?.isSymbolicLink()) {
    throw new Error(`${what} is a link; Freelens does not save through links.`);
  }

  const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);

  try {
    await writeFile(temporary, data, typeof data === "string" ? { encoding: "utf8", flag: "wx" } : { flag: "wx" });

    if (existing) await chmod(temporary, existing.mode & 0o777);

    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(temporary, path);

        return;
      } catch (error) {
        if (attempt >= 3 || !retryable.has((error as NodeJS.ErrnoException).code ?? "")) throw error;

        await new Promise((done) => setTimeout(done, 20 * attempt));
      }
    }
  } catch (error) {
    await rm(temporary, { force: true });

    throw error;
  }
}
