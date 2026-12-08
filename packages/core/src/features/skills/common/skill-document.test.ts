/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  changesOnlyGeneratedSections,
  generatedSectionEnd,
  generatedSectionStart,
  isValidSkillName,
  newSkillText,
  parseSkill,
  skillMetadataKeys,
  toSkillName,
  withSkillMetadata,
} from "./skill-document";

const skill = (body: string, extra = "") => `---\nname: team-map\ndescription: Who owns what.\n${extra}---\n\n${body}`;

describe("skill documents", () => {
  it("reads the front matter and the body of a SKILL.md", () => {
    const parsed = parseSkill(skill("# Teams\n", "license: MIT\nmetadata:\n  author: me\n"), "team-map");

    expect(parsed.problems).toEqual([]);
    expect(parsed.frontMatter).toMatchObject({
      name: "team-map",
      description: "Who owns what.",
      metadata: { author: "me" },
      fields: { license: "MIT" },
    });
    expect(parsed.body).toBe("\n# Teams\n");
  });

  it("names what makes a skill invalid", () => {
    expect(parseSkill("# no front matter").problems[0]).toMatch(/no front matter/);
    expect(parseSkill("---\nname: Bad_Name\ndescription: x\n---\n").problems[0]).toMatch(/not valid/);
    expect(parseSkill("---\nname: a\n---\n").problems[0]).toMatch(/description is missing/);
    expect(parseSkill(skill(""), "other-folder").problems[0]).toMatch(/differs from the name of its folder/);
    expect(parseSkill("---\nname: [\n---\n").problems[0]).toMatch(/not valid YAML/);
  });

  it("takes a missing name from the folder only when asked, as for skills written for Claude Code", () => {
    const text = "---\ndescription: Claude Code names it after its folder.\n---\n";

    expect(parseSkill(text, "deploy").problems[0]).toMatch(/name is missing/);
    expect(parseSkill(text, "deploy", { nameFromFolder: true })).toMatchObject({
      frontMatter: { name: "deploy" },
      problems: [],
    });
    expect(parseSkill(text, "Not_Valid", { nameFromFolder: true }).problems[0]).toMatch(/not valid/);
  });

  describe("hostile front matter", () => {
    const bomb = (levels: number) => {
      const lines = ["lol0: &a0 [x, x, x, x, x, x, x, x, x]"];

      for (let level = 1; level < levels; level += 1) {
        lines.push(`lol${level}: &a${level} [${Array.from({ length: 9 }, () => `*a${level - 1}`).join(", ")}]`);
      }

      return skill("Body\n", `${lines.join("\n")}\n`);
    };

    it("is refused when it has aliases, without expanding them", () => {
      const started = Date.now();
      const parsed = parseSkill(bomb(9));

      expect(parsed.problems.join(" ")).toMatch(/aliases, which are not supported/);
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it("is left as it is by withSkillMetadata, which would serialise the expansion", () => {
      const text = bomb(5);

      expect(withSkillMetadata(text, { [skillMetadataKeys.updated]: "now" })).toBe(text);
    });

    it("is refused over 64 KiB before it is parsed", () => {
      const parsed = parseSkill(skill("Body\n", `padding: ${"x".repeat(70 * 1024)}\n`));

      expect(parsed.problems.join(" ")).toMatch(/larger than 64 KiB/);
      expect(parsed.frontMatter.fields).toEqual({});
    });

    it("counts bytes, not characters", () => {
      expect(parseSkill(skill(`${"é".repeat(40 * 1024)}\n`)).problems.join(" ")).toMatch(/larger than 64 KiB/);
    });

    it("still reads a byte order mark and CRLF line ends", () => {
      const parsed = parseSkill("\uFEFF---\r\nname: team-map\r\ndescription: Who owns what.\r\n---\r\n\r\nBody\r\n");

      expect(parsed.problems).toEqual([]);
      expect(parsed.frontMatter.name).toBe("team-map");
    });

    it("keeps a __proto__ key from polluting objects", () => {
      const parsed = parseSkill(skill("Body\n", "metadata:\n  __proto__:\n    polluted: yes\n"));

      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.keys(parsed.frontMatter.metadata)).not.toContain("polluted");
    });
  });

  it("follows the naming rule of the format", () => {
    expect(isValidSkillName("pdf-processing")).toBe(true);
    expect(isValidSkillName("pdf--processing")).toBe(false);
    expect(isValidSkillName("-pdf")).toBe(false);
    expect(isValidSkillName("x".repeat(65))).toBe(false);
    expect(toSkillName("Prod EU (kind)")).toBe("prod-eu-kind");
  });

  it("sets and removes metadata, keeping the other fields and the body", () => {
    const text = withSkillMetadata(skill("Body\n", "license: MIT\n"), {
      [skillMetadataKeys.updated]: "2026-12-04T10:00:00.000Z",
    });

    expect(parseSkill(text).frontMatter.metadata).toEqual({ [skillMetadataKeys.updated]: "2026-12-04T10:00:00.000Z" });
    expect(parseSkill(text).frontMatter.fields.license).toBe("MIT");
    expect(parseSkill(text).body).toBe("\nBody\n");
    expect(
      parseSkill(withSkillMetadata(text, { [skillMetadataKeys.updated]: undefined })).frontMatter.fields,
    ).not.toHaveProperty("metadata");
  });

  it("writes a new skill that reads back", () => {
    expect(
      parseSkill(newSkillText("runbook", "How to restart things: use it when asked to.", "Steps"), "runbook").problems,
    ).toEqual([]);
  });

  describe("generated sections", () => {
    const generated = (content: string) => `${generatedSectionStart("namespaces")}\n${content}\n${generatedSectionEnd}`;
    const before = skill(`# Notes by hand\n\n${generated("- 3 namespaces")}\n`);

    it("tells a change of generated sections only", () => {
      const after = withSkillMetadata(before.replace("- 3 namespaces", "- 4 namespaces"), {
        [skillMetadataKeys.updated]: "2026-12-04T10:00:00.000Z",
      });

      expect(changesOnlyGeneratedSections(before, after)).toBe(true);
    });

    it("tells a change of the user's text, or of the sections themselves", () => {
      expect(changesOnlyGeneratedSections(before, before.replace("Notes by hand", "Notes"))).toBe(false);
      expect(changesOnlyGeneratedSections(before, before.replace(generated("- 3 namespaces"), ""))).toBe(false);
      expect(changesOnlyGeneratedSections(skill("plain\n"), skill("plainer\n"))).toBe(false);
    });
  });
});
