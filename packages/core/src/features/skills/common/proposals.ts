/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { hasFrontMatter, mapGeneratedSections, newSkillText, parseSkill, serializeSkill } from "./skill-document";

import type { SkillScope } from "./scopes";

/** What propose_skill_edit gets: a whole new SKILL.md, or replacements of parts of the current one. */
export interface SkillEditRequest {
  readonly content?: string;
  readonly edits?: readonly { readonly old: string; readonly new: string }[];
  /** The description of a new skill whose content has no front matter. */
  readonly description?: string;
}

/** A change of a skill that waits for the user, or that was decided. */
export interface SkillProposal {
  readonly id: string;
  readonly scope: SkillScope;
  readonly skill: string;
  /** The text before the change; undefined for a new skill. */
  readonly before?: string;
  readonly after: string;
  /** A unified diff of the change, for the user to review. */
  readonly diff: string;
  readonly reason: string;
  /** Who proposed it, e.g. "Claude Code (haiku) in a chat on prod-eu". */
  readonly author: string;
  readonly time: string;
  /** Whether it changes nothing but generated sections. */
  readonly generatedOnly: boolean;
  /** The clusters it was written from, whose shape becomes its baseline once saved. */
  readonly clusterIds: readonly string[];
  readonly state: "pending" | "approved" | "rejected";
}

const wrapperLines =
  /^(?:\[Text from the cluster \(generated section [^\n]*\]|(?:BEGIN|END)-CLUSTER-DATA-[0-9a-f]{16})$/;

/**
 * read_skill hands out each generated section between the lines that mark it as cluster text. A
 * model that copies the skill back would save those lines into it, so inside the generated
 * sections they are taken out again.
 */
export const withoutClusterDataWrappers = (text: string): string =>
  mapGeneratedSections(text, ({ content }) =>
    content
      .split("\n")
      .filter((line) => !wrapperLines.test(line.trimEnd()))
      .join("\n"),
  );

/** The new text of a skill from an edit request, or what is wrong with the request. */
export function proposedSkillText(
  name: string,
  current: string | undefined,
  request: SkillEditRequest,
): { readonly text: string } | { readonly error: string } {
  let text: string;

  if (request.content !== undefined) {
    if (hasFrontMatter(request.content)) {
      text = request.content;
    } else if (current !== undefined) {
      // The body alone: the skill keeps its front matter.
      text = serializeSkill(parseSkill(current).frontMatter.fields, request.content);
    } else if (request.description) {
      text = newSkillText(name, request.description, request.content);
    } else {
      return { error: "A new skill needs front matter (name and description) or a description." };
    }
  } else if (request.edits?.length) {
    if (current === undefined) {
      return { error: `There is no skill ${name} to edit: give its whole content instead.` };
    }

    text = current;

    for (const [index, edit] of request.edits.entries()) {
      const occurrences = edit.old ? text.split(edit.old).length - 1 : 0;

      if (occurrences !== 1) {
        return {
          error: `Edit ${index + 1}: the text to replace must occur exactly once in the skill, and occurs ${occurrences} times. Read the skill again with read_skill.`,
        };
      }

      text = text.replace(edit.old, () => edit.new);
    }
  } else {
    return { error: "Give the new content, or edits." };
  }

  text = withoutClusterDataWrappers(text);

  if (!text.endsWith("\n")) {
    text = `${text}\n`;
  }

  if (current !== undefined && text === current) {
    return { error: "The change changes nothing." };
  }

  const { problems } = parseSkill(text, name);

  return problems.length > 0 ? { error: `The skill would not be valid: ${problems.join(" ")}` } : { text };
}
