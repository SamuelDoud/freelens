/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { skillInstructions } from "./instructions";
import { maxListedUserSkillCharacters, maxListedUserSkills, shortPath } from "./user-skills";

import type { SkillContext, SkillSummary } from "./scopes";

const context: SkillContext = { cluster: { id: "c1", name: "prod" } };

const skill = (name: string, origin: SkillSummary["origin"], description = `About ${name}.`): SkillSummary => ({
  name,
  description,
  origin,
  label: origin === "user" ? "Yours" : "Global",
  generated: false,
  problems: [],
});

describe("the skills in a chat's instructions", () => {
  it("says nothing of the user's own skills when there are none", () => {
    const text = skillInstructions(context, [skill("runbook", "global")]);

    expect(text).toContain("  - runbook (Global): About runbook.");
    expect(text).not.toContain("own skills");
  });

  it("lists the user's own skills apart, read-only and without running their commands", () => {
    const text = skillInstructions(context, [skill("runbook", "global"), skill("deploy-checklist", "user")]);

    expect(text).toContain(
      "- The user's own skills, from the skill folders of their other agents; read them with read_skill as the others:\n  - deploy-checklist: About deploy-checklist.",
    );
    expect(text).toContain("never try to run their scripts or commands");
    expect(text).toContain("never propose changes of them");
    expect(text).not.toContain("deploy-checklist (Yours)");
  });

  it("lists at most so many of the user's skills and says how many more there are", () => {
    const many = Array.from({ length: maxListedUserSkills + 5 }, (_, index) => skill(`skill-${index}`, "user"));
    const text = skillInstructions(context, many);

    expect(text.match(/^ {2}- skill-/gm)).toHaveLength(maxListedUserSkills);
    expect(text).toContain("- 5 more of the user's own skills are not listed.");
  });

  it("keeps the lines of the user's skills within their characters, cutting each description", () => {
    const long = Array.from({ length: maxListedUserSkills }, (_, index) =>
      skill(`skill-${index}`, "user", "x".repeat(1000)),
    );
    const text = skillInstructions(context, long);
    const lines = text.match(/^ {2}- skill-.*$/gm) ?? [];

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n").length).toBeLessThanOrEqual(maxListedUserSkillCharacters);
    expect(lines.every((line) => line.length < 330)).toBe(true);
    expect(text).toContain(`- ${maxListedUserSkills - lines.length} more of the user's own skills are not listed.`);
  });

  it("does not count the user's skills against the cap of Freelens's own", () => {
    const text = skillInstructions(context, [
      ...Array.from({ length: 60 }, (_, index) => skill(`global-${index}`, "global")),
      skill("deploy-checklist", "user"),
    ]);

    expect(text).not.toMatch(/^- \d+ more are not listed/m);
    expect(text).toContain("  - deploy-checklist: About deploy-checklist.");
  });
});

describe("shortPath", () => {
  it("writes a path in the home folder with ~", () => {
    expect(shortPath("/home/me/.claude/skills", "/home/me")).toBe("~/.claude/skills");
    expect(shortPath("/home/meadow/skills", "/home/me")).toBe("/home/meadow/skills");
    expect(shortPath("/srv/skills", "")).toBe("/srv/skills");
  });
});
