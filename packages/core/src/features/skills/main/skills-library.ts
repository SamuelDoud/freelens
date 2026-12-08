/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash } from "node:crypto";
import { cp, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { scopeKey } from "../common/scopes";
import {
  isUnreadable,
  isValidSkillName,
  maxSkillBytes,
  parseSkill,
  serializeSkill,
  skillFileName,
  skillMetadataKeys,
  toSkillName,
  withSkillMetadata,
} from "../common/skill-document";
import { readZip } from "./read-zip";
import {
  insideRoot,
  isLink,
  realPathInside,
  realRootOf,
  refuseLink,
  refuseLinkedFolder,
  writeFileAtomic,
} from "./safe-fs";

import type { SkillScope } from "../common/scopes";

/** The file that ties a scope's folder to the multiviews or clusters it is for, by their ids. */
export const scopeMarkerFile = ".freelens-scope.json";
/** The hidden folder of a skill that holds its versions. */
export const historyFolder = ".history";
/** Where deleted skills go, in the skills folder, so that a deletion can be undone by hand. */
export const trashFolder = ".trash";

const maxVersions = 100;
const maxReferenceBytes = 256 * 1024;
const maxListedFiles = 200;
const maxLinkCheckDepth = 4;
const maxVersionAttempts = 5;
/** The most of a SKILL.md Freelens opens whole, to show or to save: more is not a skill, but a mistake. */
const maxEditableBytes = 1024 * 1024;
const importLimits = { maxEntries: 500, maxTotalBytes: 10 * 1024 * 1024 };

export interface LocalSkill {
  readonly name: string;
  readonly path: string;
  readonly text: string;
  /** Why the skill cannot be used as it is, such as a SKILL.md that is a link out of the skills folder. */
  readonly problem?: string;
}

export interface ImportResult {
  readonly name: string;
  /** The links of an imported folder that were not copied. */
  readonly linksLeftOut: number;
}

/** A skill was edited between the moment a change was prepared and the moment it was saved. */
export class SkillChangedError extends Error {
  constructor(name: string) {
    super(`The skill ${name} changed since this change was prepared.`);
  }
}

export interface SkillChange {
  readonly author: string;
  readonly reason: string;
}

/** One change of a skill's SKILL.md, in its history. */
export interface SkillVersion extends SkillChange {
  readonly id: string;
  readonly time: string;
  /** The text before the change; undefined when the change created the skill. */
  readonly before?: string;
  /** The text after it; undefined when the change deleted the skill. */
  readonly after?: string;
}

const linkedOutside = (name: string) =>
  `The SKILL.md of ${name} links outside the skills folder; Freelens does not read or save through such links.`;

/** An id as a folder name: itself when it is a plain name, else a hash of it. */
const pathSegmentOf = (id: string) =>
  /^[A-Za-z0-9._-]{1,64}$/.test(id) && id !== "." && id !== ".."
    ? id
    : createHash("sha256").update(id).digest("hex").slice(0, 16);

const tooLargeToKeep = "(the text was too large to keep in the history)";

/** The first bytes of a file, and whether there was more; undefined when it does not exist or is not a plain file. */
export async function readHead(path: string, bytes: number): Promise<{ text: string; truncated: boolean } | undefined> {
  // A pipe or a device would block or never end.
  if (!(await stat(path).catch(() => undefined))?.isFile()) return undefined;

  const handle = await open(path, "r").catch(() => undefined);

  if (!handle) return undefined;

  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);

    return { text: buffer.subarray(0, bytesRead).toString("utf8"), truncated: bytesRead === bytes };
  } finally {
    await handle.close();
  }
}

/** A SKILL.md whole, unless it is too large to edit in Freelens: a truncated text must never reach an editor. */
async function readSkillText(path: string, name: string): Promise<string | undefined> {
  const info = await stat(path).catch(() => undefined);

  if (info && info.size > maxEditableBytes) {
    throw new Error(
      `The SKILL.md of ${name} is too large to edit in Freelens (over ${maxEditableBytes / 1024 / 1024} MiB).`,
    );
  }

  return readText(path);
}

export const isHidden = (name: string) => name.startsWith(".");

const readText = (path: string) => readFile(path, "utf8").catch(() => undefined);

const directories = async (path: string) =>
  (await readdir(path, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && !isHidden(entry.name))
    .map((entry) => entry.name)
    .sort();

const checkedName = (name: string) => {
  if (!isValidSkillName(name)) {
    throw new Error(`"${name}" is not a valid skill name: lowercase letters, digits and single hyphens.`);
  }

  return name;
};

/** The files of a skill folder other than its SKILL.md, relative to it; hidden ones and links left out. */
export async function listSkillFiles(path: string): Promise<string[]> {
  const found: string[] = [];

  const walk = async (directory: string, prefix: string, depth: number) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (found.length >= maxListedFiles || isHidden(entry.name)) continue;

      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory() && depth < 3) {
        await walk(join(directory, entry.name), relative, depth + 1);
      } else if (entry.isFile() && relative !== skillFileName) {
        found.push(relative);
      }
    }
  };

  await walk(path, "", 0);

  return found.sort();
}

/**
 * A file of the skill in the folder `path`, by its path relative to that folder: never SKILL.md, a
 * hidden file or one above the folder, and never through a link that leads out of `realRoot`
 * (`where` names it in the error).
 */
export async function readFileOfSkill(
  path: string,
  realRoot: string,
  name: string,
  file: string,
  where: string,
): Promise<string> {
  const relative = normalize(file).replace(/^[/\\]+/, "");

  if (
    isAbsolute(file) ||
    relative.split(/[/\\]/).some((part) => part === ".." || isHidden(part) || part.includes(":")) ||
    relative === skillFileName
  ) {
    throw new Error(`There is no file ${file} in the skill ${name}.`);
  }

  const real = await realpath(join(path, relative)).catch(() => undefined);

  if (real !== undefined && !insideRoot(realRoot, real)) {
    throw new Error(`The file ${file} of the skill ${name} links outside ${where}; it is not read.`);
  }

  const info = real === undefined ? undefined : await stat(real).catch(() => undefined);

  if (!info?.isFile()) {
    throw new Error(`There is no file ${file} in the skill ${name}.`);
  }

  if (info.size > maxReferenceBytes) {
    throw new Error(`The file ${file} is larger than ${maxReferenceBytes / 1024} KiB.`);
  }

  return readFile(real as string, "utf8");
}

/**
 * The user's skills as plain folders: `global/`, `multiview/<name>/` and `cluster/<name>/` under the
 * skills folder, one folder per skill in the Agent Skills format. A scope's folder is found by the
 * ids in its marker file, so that it survives the renaming of either the folder or what it is for,
 * and else by its name, so that a folder written by hand or shared through Git is found too.
 */
export class SkillsLibrary {
  constructor(
    private readonly root: () => string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private readonly queues = new Map<string, Promise<void>>();

  get directory() {
    return this.root();
  }

  /** The folder of a scope; with `create`, made (and marked) when it does not exist. */
  async scopeDirectory(scope: SkillScope, create = false): Promise<string | undefined> {
    if (scope.kind === "global") {
      const path = join(this.root(), "global");

      if (create) await mkdir(path, { recursive: true });

      return path;
    }

    const base = join(this.root(), scope.kind);
    const folders = await directories(base);
    let byName: string | undefined;
    const wanted = toSkillName(scope.name) || pathSegmentOf(scope.id);

    for (const folder of folders) {
      const marker = await this.readMarker(join(base, folder));

      if (marker.includes(scope.id)) {
        return join(base, folder);
      }

      // A folder that another scope marked is that scope's, whatever its name.
      if (folder === wanted && marker.length === 0) {
        byName = folder;
      }
    }

    if (byName) {
      const path = join(base, byName);

      if (create) await this.writeMarker(path, [...(await this.readMarker(path)), scope.id]);

      return path;
    }

    if (!create) {
      return undefined;
    }

    const taken = new Set(folders);
    let free = wanted;

    for (let number = 2; taken.has(free); number += 1) free = `${wanted}-${number}`;

    const path = join(base, free);

    await mkdir(path, { recursive: true });
    await this.writeMarker(path, [scope.id]);

    return path;
  }

  async list(scope: SkillScope): Promise<LocalSkill[]> {
    const directory = await this.scopeDirectory(scope);

    if (!directory) {
      return [];
    }

    const skills = await Promise.all(
      (await directories(directory)).map(async (name) => {
        const path = join(directory, name);
        const file = join(path, skillFileName);

        if (!(await lstat(file).catch(() => undefined))) return undefined;

        if (!(await realPathInside(await realRootOf(this.root()), file))) {
          return { name, path, text: "", problem: linkedOutside(name) };
        }

        const head = await readHead(file, maxSkillBytes + 1);

        if (head === undefined) return undefined;

        return head.truncated
          ? {
              name,
              path,
              text: head.text,
              problem: `The SKILL.md of ${name} is larger than ${maxSkillBytes / 1024} KiB: move details into files under references/.`,
            }
          : { name, path, text: head.text };
      }),
    );

    return skills.filter((skill) => skill !== undefined);
  }

  async read(scope: SkillScope, name: string): Promise<LocalSkill | undefined> {
    const path = await this.skillDirectory(scope, name);

    if (!path) return undefined;

    const file = join(path, skillFileName);

    if ((await lstat(file).catch(() => undefined)) && !(await realPathInside(await realRootOf(this.root()), file))) {
      throw new Error(linkedOutside(name));
    }

    const text = await readSkillText(file, name);

    return text !== undefined ? { name, path, text } : undefined;
  }

  /** The other files of a skill (its references, scripts, assets), relative to its folder. */
  async files(scope: SkillScope, name: string): Promise<string[]> {
    const path = await this.skillDirectory(scope, name);

    return path ? listSkillFiles(path) : [];
  }

  /** A file of a skill other than SKILL.md, by its path relative to the skill's folder. */
  async readSkillFile(scope: SkillScope, name: string, file: string): Promise<string> {
    const path = await this.skillDirectory(scope, name);

    if (!path) {
      throw new Error(`There is no file ${file} in the skill ${name}.`);
    }

    return readFileOfSkill(path, await realRootOf(this.root()), name, file, "the skills folder");
  }

  /**
   * Saves a skill's SKILL.md and records the change in its history. An edit made outside Freelens
   * since the last recorded version is recorded first, so that every state can be gone back to.
   */
  write(
    scope: SkillScope,
    name: string,
    text: string,
    change: SkillChange,
    expectBefore?: { readonly text: string | undefined },
  ): Promise<void> {
    return this.serialized(scope, name, () => this.writeNow(scope, name, text, change, expectBefore));
  }

  private async writeNow(
    scope: SkillScope,
    name: string,
    text: string,
    change: SkillChange,
    expectBefore?: { readonly text: string | undefined },
  ): Promise<void> {
    const directory = await this.scopeDirectory(scope, true);
    const path = join(directory as string, checkedName(name));

    await mkdir(path, { recursive: true });
    await this.assertInside(path, `The folder of the skill ${name}`);

    const file = join(path, skillFileName);

    await refuseLink(file, `The SKILL.md of ${name}`);
    await this.assertHistoryFolder(path, name);

    const current = await readSkillText(file, name);

    if (expectBefore && current !== expectBefore.text) {
      throw new SkillChangedError(name);
    }

    await this.recordOutsideEdit(path, current);
    await writeFileAtomic(file, text, `The SKILL.md of ${name}`);
    await this.record(path, { ...change, before: current, after: text });
  }

  /** Moves a skill to the trash folder, recording the deletion in the history it takes along. */
  remove(scope: SkillScope, name: string, change: SkillChange): Promise<void> {
    return this.serialized(scope, name, () => this.removeNow(scope, name, change));
  }

  private async removeNow(scope: SkillScope, name: string, change: SkillChange): Promise<void> {
    const path = await this.skillDirectory(scope, name);

    if (!path) return;

    const current = await readSkillText(join(path, skillFileName), name).catch(() => tooLargeToKeep);

    await this.recordOutsideEdit(path, current);
    await this.record(path, { ...change, before: current, after: undefined });

    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    const target = join(
      this.root(),
      trashFolder,
      scope.kind === "global" ? "global" : `${scope.kind}-${pathSegmentOf(scope.id)}`,
      `${name}-${stamp}`,
    );

    await mkdir(dirname(target), { recursive: true });
    await rename(path, target);
  }

  /** The changes of a skill, newest first. */
  async history(scope: SkillScope, name: string): Promise<SkillVersion[]> {
    const path = await this.skillDirectory(scope, name);

    return path ? (await this.versions(path)).reverse() : [];
  }

  /** Saves the text a version left the skill with, as a change of its own. */
  restore(scope: SkillScope, name: string, versionId: string, author: string): Promise<void> {
    return this.serialized(scope, name, async () => {
      const version = (await this.history(scope, name)).find((candidate) => candidate.id === versionId);

      if (version?.after === undefined) {
        throw new Error("There is no such version to restore.");
      }

      await this.writeNow(scope, name, version.after, { author, reason: `Restored the version of ${version.time}` });
    });
  }

  /** Undoes the last change: the skill goes back to the text before it. */
  undo(scope: SkillScope, name: string, author: string): Promise<void> {
    return this.serialized(scope, name, async () => {
      const [last] = await this.history(scope, name);

      if (!last) {
        throw new Error("The skill has no change to undo.");
      }

      if (last.before === undefined) {
        await this.removeNow(scope, name, { author, reason: `Undid: ${last.reason}` });
      } else {
        await this.writeNow(scope, name, last.before, { author, reason: `Undid: ${last.reason}` });
      }
    });
  }

  /**
   * Imports a skill: a folder with a SKILL.md, a SKILL.md file, or a zip archive of a skill folder.
   * The skill keeps where it came from in its metadata. Links in a folder are left out, and a skill
   * that holds a link is not imported into.
   */
  async importFrom(scope: SkillScope, source: string, author: string): Promise<ImportResult> {
    const info = await stat(source).catch(() => undefined);

    if (!info) {
      throw new Error(`${source} does not exist.`);
    }

    const origin = `imported from ${basename(source)} on ${this.now().toISOString().slice(0, 10)}`;
    const named = (text: string, fallback: string) => {
      const parsed = parseSkill(text);
      const { frontMatter } = parsed;

      if (isUnreadable(parsed)) throw new Error(`${source} cannot be imported: ${parsed.problems.join(" ")}`);

      const name = isValidSkillName(frontMatter.name) ? frontMatter.name : toSkillName(fallback);

      if (!name) throw new Error("The skill has no valid name.");

      return name;
    };
    const save = async (name: string, text: string, files: { path: string; data: Buffer }[], linksLeftOut = 0) => {
      const directory = (await this.scopeDirectory(scope, true)) as string;
      const path = join(directory, checkedName(name));

      await this.refuseLinksIn(path, name);

      for (const file of files) {
        const relative = normalize(file.path);

        if (
          isAbsolute(relative) ||
          relative.split(sep).some((part) => part === ".." || part === historyFolder || part.includes(":"))
        ) {
          continue;
        }

        await mkdir(dirname(join(path, relative)), { recursive: true });
        await this.assertInside(dirname(join(path, relative)), `The folder of the skill ${name}`);
        await writeFileAtomic(join(path, relative), file.data, relative);
      }

      const parsed = parseSkill(text);
      const withName =
        parsed.frontMatter.name === name ? text : serializeSkill({ ...parsed.frontMatter.fields, name }, parsed.body);

      await this.write(scope, name, withSkillMetadata(withName, { [skillMetadataKeys.source]: origin }), {
        author,
        reason: `Imported from ${source}`,
      });

      return { name, linksLeftOut };
    };

    if (info.isDirectory()) {
      await refuseLink(join(source, skillFileName), `The ${skillFileName} of ${source}`);

      const text = await readSkillText(join(source, skillFileName), basename(source));

      if (text === undefined) {
        throw new Error(`${source} has no ${skillFileName}: a skill is a folder with a ${skillFileName} in it.`);
      }

      const name = named(text, basename(source));
      const directory = (await this.scopeDirectory(scope, true)) as string;

      let linksLeftOut = 0;

      await this.refuseLinksIn(join(directory, checkedName(name)), name);
      await cp(source, join(directory, name), {
        recursive: true,
        filter: async (path) => {
          if (await isLink(path)) {
            linksLeftOut += 1;

            return false;
          }

          return (
            !basename(path).startsWith(".git") && basename(path) !== historyFolder && basename(path) !== skillFileName
          );
        },
      });

      return save(name, text, [], linksLeftOut);
    }

    if (extname(source).toLowerCase() === ".zip") {
      const entries = readZip(await readFile(source), importLimits);
      const skillFile = entries
        .filter((entry) => entry.path.split("/").pop() === skillFileName && entry.path.split("/").length <= 2)
        .sort((a, b) => a.path.length - b.path.length)[0];

      if (!skillFile) {
        throw new Error(`The archive has no ${skillFileName} at its top or in a folder at its top.`);
      }

      const prefix = skillFile.path.slice(0, -skillFileName.length);
      const text = skillFile.data.toString("utf8");
      const name = named(text, prefix.replace(/\/$/, "") || basename(source, extname(source)));

      return save(
        name,
        text,
        entries
          .filter((entry) => entry !== skillFile && entry.path.startsWith(prefix))
          .map((entry) => ({ path: entry.path.slice(prefix.length), data: entry.data })),
      );
    }

    const text = await readSkillText(source, basename(dirname(source)));

    if (text === undefined) throw new Error(`${source} cannot be read.`);

    return save(named(text, basename(dirname(source))), text, []);
  }

  /**
   * What the folder holds now, cheaply: the path, size and time of every skill file and folder.
   * Equal signatures mean nothing a chat reads has changed. Hidden folders are left out.
   */
  async signature(maxEntries = 5000): Promise<string> {
    const parts: string[] = [];

    const walk = async (directory: string, depth: number) => {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        if (parts.length >= maxEntries || (isHidden(entry.name) && entry.name !== scopeMarkerFile)) continue;

        const path = join(directory, entry.name);
        const info = await stat(path).catch(() => undefined);

        if (!info) continue;

        parts.push(`${path}:${info.size}:${info.mtimeMs}`);

        if (entry.isDirectory() && depth < 4) {
          await walk(path, depth + 1);
        }
      }
    };

    await walk(this.root(), 0);

    return parts.join("\n");
  }

  /** One change of a skill at a time, in the order asked, so that its history numbers never collide. */
  private serialized<T>(scope: SkillScope, name: string, run: () => Promise<T>): Promise<T> {
    const key = `${scopeKey(scope)}/${name}`;
    const result = (this.queues.get(key) ?? Promise.resolve()).then(run);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );

    this.queues.set(key, tail);
    void tail.then(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key);
    });

    return result;
  }

  private async skillDirectory(scope: SkillScope, name: string) {
    if (!isValidSkillName(name)) return undefined;

    const directory = await this.scopeDirectory(scope);
    const path = directory && join(directory, name);

    if (
      path &&
      (await lstat(path).catch(() => undefined)) &&
      !(await realPathInside(await realRootOf(this.root()), path))
    ) {
      return undefined;
    }

    return path;
  }

  /** A skill that holds a link, near its top, is not written into: the link may lead anywhere. */
  private async refuseLinksIn(path: string, name: string) {
    const walk = async (directory: string, depth: number) => {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        if (entry.isSymbolicLink()) {
          throw new Error(
            `The skill ${name} holds a link (${relative(path, join(directory, entry.name))}); Freelens does not import into it. Remove the link first.`,
          );
        }

        if (entry.isDirectory() && depth < maxLinkCheckDepth) await walk(join(directory, entry.name), depth + 1);
      }
    };

    await walk(path, 0);
  }

  private async assertInside(path: string, what: string) {
    if (!(await realPathInside(await realRootOf(this.root()), path))) {
      throw new Error(`${what} links outside the skills folder; Freelens does not save through such links.`);
    }
  }

  private async assertHistoryFolder(path: string, name: string) {
    await refuseLinkedFolder(join(path, historyFolder), `The history of ${name}`);
  }

  private async readMarker(directory: string): Promise<string[]> {
    try {
      const value = JSON.parse((await readText(join(directory, scopeMarkerFile))) ?? "{}") as { ids?: unknown };

      return Array.isArray(value.ids) ? value.ids.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  }

  private async writeMarker(directory: string, ids: string[]) {
    await writeFileAtomic(
      join(directory, scopeMarkerFile),
      `${JSON.stringify({ ids: [...new Set(ids)] }, null, 2)}\n`,
      `The scope marker ${scopeMarkerFile}`,
    );
  }

  private async versions(path: string): Promise<SkillVersion[]> {
    const directory = join(path, historyFolder);

    if (await isLink(directory)) return [];

    const files = (await readdir(directory).catch(() => [])).filter((file) => /^\d+\.json$/.test(file)).sort();
    const versions = await Promise.all(
      files.map(async (file) => {
        try {
          return {
            ...(JSON.parse(await readFile(join(directory, file), "utf8")) as Omit<SkillVersion, "id">),
            id: file.slice(0, -5),
          };
        } catch {
          return undefined;
        }
      }),
    );

    return versions.filter((version) => version !== undefined);
  }

  private async recordOutsideEdit(path: string, current: string | undefined) {
    const versions = await this.versions(path);
    const last = versions[versions.length - 1];

    if (current !== undefined && last && last.after !== current) {
      await this.record(path, {
        author: "outside Freelens",
        reason: "Edited outside Freelens",
        before: last.after,
        after: current,
      });
    }
  }

  private async record(path: string, version: Omit<SkillVersion, "id" | "time">) {
    const directory = join(path, historyFolder);
    const versions = await this.versions(path);

    await refuseLinkedFolder(directory, "The history folder");
    await mkdir(directory, { recursive: true });

    const numbers = (await readdir(directory).catch(() => []))
      .filter((file) => /^\d+\.json$/.test(file))
      .map((file) => Number.parseInt(file, 10));
    const content = JSON.stringify({ time: this.now().toISOString(), ...version });

    // A version file is never overwritten: a number that is taken (by another Freelens, or by a link) is skipped.
    for (let next = Math.max(0, ...numbers) + 1, attempt = 1; ; next += 1, attempt += 1) {
      try {
        await writeFile(join(directory, `${String(next).padStart(6, "0")}.json`), content, {
          encoding: "utf8",
          flag: "wx",
        });

        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= maxVersionAttempts) throw error;
      }
    }

    for (const old of versions.slice(0, Math.max(0, versions.length + 1 - maxVersions))) {
      await rm(join(directory, `${old.id}.json`), { force: true });
    }
  }
}
