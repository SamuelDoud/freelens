/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { SkillSummary } from "./scopes";

/**
 * Where the user's agents keep their skills, relative to the home folder: Claude Code's personal
 * skills, the folder of the Agent Skills format that Codex reads, and Codex's earlier one.
 */
export const suggestedUserSkillFolders = [".claude/skills", ".agents/skills", ".codex/skills"] as const;

export const maxUserSkillFolders = 10;
/** The most skills read from one folder; a folder with more says how many it left out. */
export const maxUserSkillsPerFolder = 200;
/** The most of the user's own skills a chat's instructions list, and the most characters their lines take. */
export const maxListedUserSkills = 30;
export const maxListedUserSkillCharacters = 6000;

/** "Use my skills": whether the chats get the skills of the user's own skill folders, and which folders. */
export interface UserSkillsSettings {
  readonly enabled: boolean;
  /** Undefined until the user changes the list: then it is the suggested folders that exist. */
  readonly folders?: readonly string[];
}

export const defaultUserSkillsSettings: UserSkillsSettings = { enabled: false };

/** A skill of one of the user's own skill folders, which Freelens reads and never changes. */
export interface UserSkillSummary extends SkillSummary {
  readonly origin: "user";
  /** The skill folders' entry it was found in. */
  readonly folder: string;
  /** The skill's own folder. */
  readonly path: string;
  /** Whether it has scripts or shell commands, which the chat cannot run. */
  readonly scripts: boolean;
}

export interface UserSkillFolderOverview {
  readonly path: string;
  readonly exists: boolean;
  readonly skills: readonly UserSkillSummary[];
  /** How many skills the folder has beyond the ones read. */
  readonly more: number;
}

export interface UserSkillsOverview {
  readonly enabled: boolean;
  /** The folders in the list; their skills only while it is on, as nothing is read while it is off. */
  readonly folders: readonly UserSkillFolderOverview[];
  /** Suggested folders that exist on this computer and are not in the list. */
  readonly suggestions: readonly string[];
  /** The home folder, to show paths in it as ~/… */
  readonly home: string;
}

const shellFence = /^\s*(?:```|~~~)\s*(?:bash|sh|shell|zsh|fish|console|powershell|pwsh|ps1)\b/im;
const commandInjection = /!`[^`\n]+`/;
const scriptPath = /(?:^|[\s(`'"[])(?:\.\/)?scripts\/\S/m;

/** Whether a skill's body runs something: a shell block, a command to inject, or a file under scripts/. */
export const bodyRunsCommands = (body: string): boolean =>
  shellFence.test(body) || commandInjection.test(body) || scriptPath.test(body);

/** A path in the home folder as ~/…, the way people write these folders. */
export const shortPath = (path: string, home: string): string => {
  if (!home) return path;

  const base = home.replace(/[/\\]+$/, "");

  if (path === base) return "~";

  return path.startsWith(`${base}/`) || path.startsWith(`${base}\\`) ? `~${path.slice(base.length)}` : path;
};
