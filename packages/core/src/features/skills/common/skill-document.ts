/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { CORE_SCHEMA, dump, load } from "js-yaml";

/** The file that makes a folder a skill, in the Agent Skills format (agentskills.io). */
export const skillFileName = "SKILL.md";

export const maxSkillNameLength = 64;
export const maxDescriptionLength = 1024;
/** A skill is read whole into a model's context: anything larger belongs in its references. */
export const maxSkillBytes = 64 * 1024;

/**
 * What Freelens records in the `metadata` map of the front matter, which the format leaves to its
 * clients: when and from what a skill was last updated, and where an imported one came from.
 */
export const skillMetadataKeys = {
  updated: "freelens-updated",
  updatedFrom: "freelens-updated-from",
  source: "freelens-source",
} as const;

export interface SkillFrontMatter {
  readonly name: string;
  readonly description: string;
  readonly metadata: Readonly<Record<string, string>>;
  /** Every field as written, the ones Freelens does not know included, so that saving keeps them. */
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface ParsedSkill {
  readonly frontMatter: SkillFrontMatter;
  readonly body: string;
  /** What is wrong with the skill; one with problems is not offered to the agents. */
  readonly problems: readonly string[];
}

const frontMatterPattern = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** A name the format allows: lowercase letters, digits and single hyphens, not at either end. */
export const isValidSkillName = (name: string): boolean =>
  name.length > 0 && name.length <= maxSkillNameLength && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);

/** A valid skill name made from any text, e.g. a cluster's name; empty when nothing is left. */
export const toSkillName = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxSkillNameLength)
    .replace(/-+$/, "");

export const hasFrontMatter = (text: string) => frontMatterPattern.test(text);

const tooLargeProblem = `It is larger than ${maxSkillBytes / 1024} KiB: move details into files under references/.`;
const aliasProblem = "The front matter has aliases, which are not supported: write each value out.";

/** Whether Freelens refused to read the text at all, so that nothing of it can be kept or imported. */
export const isUnreadable = (parsed: ParsedSkill) =>
  parsed.problems.includes(tooLargeProblem) || parsed.problems.includes(aliasProblem);

const byteLength = (text: string) => new TextEncoder().encode(text).length;

const readFields = (yaml: string): Record<string, unknown> | string => {
  try {
    const value = load(yaml, { schema: CORE_SCHEMA, maxAliases: 0 });

    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : "The front matter is not a map of fields.";
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);

    return /alias/i.test(message) ? aliasProblem : `The front matter is not valid YAML: ${message}`;
  }
};

export interface ParseSkillOptions {
  /**
   * A missing name is the folder's, as Claude Code takes it, rather than a problem: for skills
   * written for other agents.
   */
  readonly nameFromFolder?: boolean;
}

/**
 * Reads a SKILL.md. `folderName` is the name of the skill's folder, which the format wants the
 * name to equal.
 */
export function parseSkill(text: string, folderName?: string, options: ParseSkillOptions = {}): ParsedSkill {
  // Before anything reads it: a large text is neither parsed nor measured twice.
  if (text.length > maxSkillBytes || (text.length * 3 > maxSkillBytes && byteLength(text) > maxSkillBytes)) {
    return {
      frontMatter: { name: "", description: "", metadata: {}, fields: {} },
      body: "",
      problems: [tooLargeProblem],
    };
  }

  const problems: string[] = [];
  const match = frontMatterPattern.exec(text);
  let fields: Record<string, unknown> = {};

  if (!match) {
    problems.push("It has no front matter: it must start with --- and the fields name and description.");
  } else {
    const read = readFields(match[1]);

    if (typeof read === "string") {
      problems.push(read);
    } else {
      fields = read;
    }
  }

  const written = typeof fields.name === "string" ? fields.name : "";
  const name = !written && options.nameFromFolder && folderName !== undefined ? folderName : written;
  const description = typeof fields.description === "string" ? fields.description.trim() : "";
  const metadata: Record<string, string> = {};

  if (typeof fields.metadata === "object" && fields.metadata !== null && !Array.isArray(fields.metadata)) {
    for (const [key, value] of Object.entries(fields.metadata)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        metadata[key] = String(value);
      }
    }
  }

  if (match) {
    if (!name) {
      problems.push("The field name is missing.");
    } else if (!isValidSkillName(name)) {
      problems.push(
        `The name "${name}" is not valid: up to ${maxSkillNameLength} lowercase letters, digits and single hyphens, not at the start or end.`,
      );
    } else if (folderName !== undefined && name !== folderName) {
      problems.push(`The name "${name}" differs from the name of its folder, "${folderName}".`);
    }

    if (!description) {
      problems.push("The field description is missing: agents choose a skill by it.");
    } else if (description.length > maxDescriptionLength) {
      problems.push(`The description is longer than ${maxDescriptionLength} characters.`);
    }
  }

  return {
    frontMatter: { name, description, metadata, fields },
    body: match ? text.slice(match[0].length) : text,
    problems,
  };
}

/** A SKILL.md from its fields and body. */
export function serializeSkill(fields: Readonly<Record<string, unknown>>, body: string): string {
  const yaml = dump(fields, { schema: CORE_SCHEMA, lineWidth: -1, noRefs: true }).trimEnd();

  return `---\n${yaml}\n---\n\n${body.replace(/^\s*\n/, "")}`;
}

/**
 * The text with these entries set in (or, when undefined, removed from) the `metadata` of its
 * front matter, leaving the rest of the fields and the body as they are.
 */
export function withSkillMetadata(text: string, entries: Readonly<Record<string, string | undefined>>): string {
  const parsed = parseSkill(text);

  if (!hasFrontMatter(text) || Object.keys(parsed.frontMatter.fields).length === 0) {
    return text;
  }

  const metadata: Record<string, string> = { ...parsed.frontMatter.metadata };

  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) {
      delete metadata[key];
    } else {
      metadata[key] = value;
    }
  }

  const { metadata: _previous, ...fields } = parsed.frontMatter.fields;

  return serializeSkill(Object.keys(metadata).length > 0 ? { ...fields, metadata } : fields, parsed.body);
}

/** A new skill's text. */
export const newSkillText = (name: string, description: string, body: string): string =>
  serializeSkill({ name, description }, body.endsWith("\n") ? body : `${body}\n`);

/**
 * Generated sections: the parts of a skill that "Generate skill" wrote from a survey of the
 * cluster, between these markers, which Markdown does not show. Agents may be allowed to update
 * them on their own; the rest of a skill is the user's.
 */
export const generatedSectionStart = (id: string) => `<!-- freelens:generated ${id} -->`;
export const generatedSectionEnd = "<!-- /freelens:generated -->";

const generatedSectionPattern = /<!-- freelens:generated ([A-Za-z0-9._-]+) -->([\s\S]*?)<!-- \/freelens:generated -->/g;

export interface GeneratedSection {
  readonly id: string;
  readonly content: string;
}

export const generatedSections = (text: string): GeneratedSection[] =>
  [...text.matchAll(generatedSectionPattern)].map((match) => ({ id: match[1], content: match[2] }));

/** The text with the content of each generated section replaced by what `change` makes of it. */
export const mapGeneratedSections = (text: string, change: (section: GeneratedSection) => string): string =>
  text.replace(
    generatedSectionPattern,
    (_, id: string, content: string) => `${generatedSectionStart(id)}${change({ id, content })}${generatedSectionEnd}`,
  );

const withoutGeneratedContent = (text: string) =>
  text.replace(generatedSectionPattern, (_, id: string) => `${generatedSectionStart(id)}${generatedSectionEnd}`);

const withoutUpdateMetadata = (text: string) =>
  hasFrontMatter(text)
    ? withSkillMetadata(text, { [skillMetadataKeys.updated]: undefined, [skillMetadataKeys.updatedFrom]: undefined })
    : text;

/**
 * Whether going from one text to the other changes nothing but the content of generated sections
 * (and the record of the update): the same sections, in the same order, and the same text around
 * them. That is what an agent may save on its own when the scope allows it.
 */
export function changesOnlyGeneratedSections(before: string, after: string): boolean {
  if (generatedSections(before).length === 0) {
    return false;
  }

  return (
    withoutGeneratedContent(withoutUpdateMetadata(before)) === withoutGeneratedContent(withoutUpdateMetadata(after))
  );
}
