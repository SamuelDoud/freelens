/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import checkSkill from "../../../../../../plugins/freelens/skills/write-freelens-check/SKILL.md?raw";
import generateSkill from "./built-in/generate-freelens-skill.md?raw";
import { parseSkill } from "./skill-document";

import type { SkillSummary } from "./scopes";

export interface BuiltInSkill {
  readonly summary: SkillSummary;
  readonly text: string;
}

const builtIn = (text: string): BuiltInSkill => {
  const { frontMatter } = parseSkill(text);

  return {
    summary: {
      name: frontMatter.name,
      description: frontMatter.description,
      origin: "builtin",
      label: "Built in",
      generated: false,
      problems: [],
    },
    text,
  };
};

/** The skills that come with Freelens; the agents read them as they read the user's. */
export const builtInSkills: readonly BuiltInSkill[] = [builtIn(checkSkill), builtIn(generateSkill)];

export const generateSkillName = "generate-freelens-skill";
