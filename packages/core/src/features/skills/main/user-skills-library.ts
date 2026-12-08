/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { maxSkillBytes, parseSkill, skillFileName } from "../common/skill-document";
import { bodyRunsCommands, maxUserSkillsPerFolder, suggestedUserSkillFolders } from "../common/user-skills";
import { realPathInside } from "./safe-fs";
import { isHidden, listSkillFiles, readFileOfSkill, readHead } from "./skills-library";

import type { UserSkillFolderOverview, UserSkillSummary } from "../common/user-skills";

/** The most entries of a folder looked at, skills and the folders that group them. */
const maxEntriesPerFolder = 1000;

const tooLarge = `It is larger than ${maxSkillBytes / 1024} KiB.`;

const isDirectory = async (path: string) => (await stat(path).catch(() => undefined))?.isDirectory() === true;
const isFile = async (path: string) => (await stat(path).catch(() => undefined))?.isFile() === true;

const visibleEntries = async (path: string) =>
  (await readdir(path).catch(() => [] as string[])).filter((name) => !isHidden(name)).sort();

/**
 * The skills of the user's own skill folders (Claude Code's, Codex's, any folder of skills in the
 * Agent Skills format), which the chats read and never change. A skill is a folder with a
 * SKILL.md in a listed folder, or one level further down, in a folder that groups skills. Nothing
 * is read through a link that leads out of the listed folder, and no file of a skill is read
 * through a link that leads out of the skill's own folder.
 */
export class UserSkillsLibrary {
  private cache?: { readonly key: string; readonly folders: Promise<UserSkillFolderOverview[]> };

  constructor(private readonly home: () => string) {}

  /** The suggested folders that exist on this computer. */
  async suggested(): Promise<string[]> {
    const home = this.home();
    const folders = suggestedUserSkillFolders.map((folder) => join(home, folder));
    const exist = await Promise.all(folders.map(isDirectory));

    return folders.filter((_, index) => exist[index]);
  }

  async exists(folder: string): Promise<boolean> {
    return isDirectory(folder);
  }

  /** The folders changed, or their list did: the next listing reads them again. */
  invalidate() {
    this.cache = undefined;
  }

  /** The skills of the folders, in their order; a name found again in a later folder is not used. */
  list(folders: readonly string[]): Promise<UserSkillFolderOverview[]> {
    const key = folders.join("\0");

    if (this.cache?.key !== key) {
      this.cache = { key, folders: this.listNow(folders) };
    }

    return this.cache.folders;
  }

  /** A skill's SKILL.md, read again, with the files of its folder. */
  async read(skill: UserSkillSummary): Promise<{ text: string; files: string[] }> {
    const real = await this.realSkillDirectory(skill);

    if ((await realPathInside(real, join(real, skillFileName))) === undefined) {
      throw new Error(`The ${skillFileName} of ${skill.name} links outside its folder, or is gone; it is not read.`);
    }

    const head = await readHead(join(real, skillFileName), maxSkillBytes + 1);

    if (!head) {
      throw new Error(`The skill ${skill.name} has no ${skillFileName} any more.`);
    }

    if (head.truncated) {
      throw new Error(`The ${skillFileName} of ${skill.name} is larger than ${maxSkillBytes / 1024} KiB.`);
    }

    return { text: head.text, files: await listSkillFiles(real) };
  }

  /** A file of a skill, confined to the skill's folder. */
  async readFile(skill: UserSkillSummary, file: string): Promise<string> {
    const real = await this.realSkillDirectory(skill);

    return readFileOfSkill(real, real, skill.name, file, "the skill's folder");
  }

  /** What the folders hold now, cheaply: the names, sizes and times of the skills and their SKILL.md. */
  async signature(folders: readonly string[]): Promise<string> {
    const parts: string[] = [];

    const look = async (path: string) => {
      const [folder, file] = await Promise.all([
        stat(path).catch(() => undefined),
        stat(join(path, skillFileName)).catch(() => undefined),
      ]);

      parts.push(`${path}:${folder?.mtimeMs}:${file?.size}:${file?.mtimeMs}`);

      return file !== undefined;
    };

    for (const folder of folders) {
      let looked = 0;

      parts.push(`${folder}:${(await stat(folder).catch(() => undefined))?.mtimeMs}`);

      for (const entry of await visibleEntries(folder)) {
        if (++looked > maxEntriesPerFolder) break;

        const path = join(folder, entry);

        if (!(await look(path)) && (await isDirectory(path))) {
          for (const inner of await visibleEntries(path)) {
            if (++looked > maxEntriesPerFolder) break;

            await look(join(path, inner));
          }
        }
      }
    }

    return parts.join("\n");
  }

  private async listNow(folders: readonly string[]): Promise<UserSkillFolderOverview[]> {
    const listed = await Promise.all(folders.map((folder) => this.listFolder(folder)));
    const first = new Map<string, string>();

    return listed.map((folder) => ({
      ...folder,
      skills: folder.skills.map((skill) => {
        const earlier = first.get(skill.name);

        if (skill.problems.length > 0) return skill;

        if (earlier !== undefined) {
          return { ...skill, problems: [`A skill of this name in ${earlier} comes first.`] };
        }

        first.set(skill.name, skill.path);

        return skill;
      }),
    }));
  }

  private async listFolder(folder: string): Promise<UserSkillFolderOverview> {
    const realRoot = await realpath(folder).catch(() => undefined);

    if (realRoot === undefined || !(await isDirectory(realRoot))) {
      return { path: folder, exists: false, skills: [], more: 0 };
    }

    const found: string[] = [];
    let looked = 0;

    for (const entry of await visibleEntries(folder)) {
      if (++looked > maxEntriesPerFolder) break;

      const path = join(folder, entry);

      if (await isFile(join(path, skillFileName))) {
        found.push(path);
      } else if (await isDirectory(path)) {
        // A folder that groups skills, such as the one Claude Code syncs skills into.
        for (const inner of await visibleEntries(path)) {
          if (++looked > maxEntriesPerFolder) break;

          if (await isFile(join(path, inner, skillFileName))) found.push(join(path, inner));
        }
      }
    }

    const skills = await Promise.all(
      found.slice(0, maxUserSkillsPerFolder).map((path) => this.summary(folder, realRoot, path)),
    );

    return { path: folder, exists: true, skills, more: Math.max(0, found.length - maxUserSkillsPerFolder) };
  }

  private async summary(folder: string, realRoot: string, path: string): Promise<UserSkillSummary> {
    const name = basename(path);
    const base = { name, description: "", origin: "user" as const, label: "Yours", folder, path, generated: false };
    const real = await realPathInside(realRoot, path);

    if (real === undefined) {
      return { ...base, scripts: false, problems: [`It links outside ${folder}; it is not read.`] };
    }

    const file = join(real, skillFileName);

    if ((await realPathInside(real, file)) === undefined) {
      return { ...base, scripts: false, problems: [`Its ${skillFileName} links outside its folder; it is not read.`] };
    }

    const head = await readHead(file, maxSkillBytes + 1);

    if (head === undefined) {
      return { ...base, scripts: false, problems: [`Its ${skillFileName} cannot be read.`] };
    }

    if (head.truncated) {
      return { ...base, scripts: false, problems: [tooLarge] };
    }

    const parsed = parseSkill(head.text, name, { nameFromFolder: true });
    const { description, fields } = parsed.frontMatter;
    // Claude Code's addition to the description, which says when to use the skill.
    const whenToUse = typeof fields.when_to_use === "string" ? fields.when_to_use.trim() : "";

    return {
      ...base,
      description: whenToUse && description ? `${description} ${whenToUse}` : description,
      problems: parsed.problems,
      scripts: (await isDirectory(join(real, "scripts"))) || bodyRunsCommands(parsed.body),
    };
  }

  /** The real folder of a listed skill, still inside its listed folder. */
  private async realSkillDirectory(skill: UserSkillSummary): Promise<string> {
    const realRoot = await realpath(skill.folder).catch(() => undefined);
    const real = realRoot === undefined ? undefined : await realPathInside(realRoot, skill.path);

    if (real === undefined) {
      throw new Error(`The skill ${skill.name} is not in ${skill.folder} any more, or links outside it.`);
    }

    return real;
  }
}
