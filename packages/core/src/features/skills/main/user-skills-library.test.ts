/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { maxUserSkillsPerFolder } from "../common/user-skills";
import { UserSkillsLibrary } from "./user-skills-library";

import type { UserSkillSummary } from "../common/user-skills";

const text = (name: string, body = "Body\n", extra = "") =>
  `---\nname: ${name}\ndescription: About ${name}.\n${extra}---\n\n${body}`;

describe("UserSkillsLibrary", () => {
  let base: string;
  let home: string;
  let folder: string;
  let library: UserSkillsLibrary;

  const write = async (path: string, content: string) => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content);
  };
  const skillIn = (root: string, name: string, content = text(name)) => write(join(root, name, "SKILL.md"), content);
  const listed = async (folders = [folder]) => (await library.list(folders)).flatMap((entry) => entry.skills);
  const find = async (name: string) =>
    (await listed()).find((skill) => skill.name === name) as UserSkillSummary | undefined;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "user-skills-"));
    home = join(base, "home");
    folder = join(home, ".claude", "skills");
    await mkdir(folder, { recursive: true });
    library = new UserSkillsLibrary(() => home);
  });

  afterEach(() => rm(base, { recursive: true, force: true }));

  it("suggests the agents' skill folders that exist", async () => {
    await mkdir(join(home, ".codex", "skills"), { recursive: true });

    expect(await library.suggested()).toEqual([folder, join(home, ".codex", "skills")]);
  });

  it("lists each skill's name and description from its front matter, and names what is wrong", async () => {
    await skillIn(folder, "runbook");
    await skillIn(folder, "no-name", "---\ndescription: Claude Code takes the folder's name.\n---\n\nBody\n");
    await skillIn(folder, "no-description", "---\nname: no-description\n---\n");
    await skillIn(folder, "Bad_Name", "---\ndescription: x\n---\n");
    await skillIn(folder, "bad-yaml", "---\nname: [\n---\n");
    await skillIn(folder, "plain", "# Just text\n");
    await skillIn(folder, "other", text("renamed"));
    await skillIn(folder, "with-when", text("with-when", "Body\n", "when_to_use: When pods crash.\n"));

    const skills = await listed();
    const problems = Object.fromEntries(skills.map((skill) => [skill.name, skill.problems.join(" ")]));

    expect(skills.find((skill) => skill.name === "runbook")).toMatchObject({
      description: "About runbook.",
      origin: "user",
      label: "Yours",
      folder,
      path: join(folder, "runbook"),
      problems: [],
      scripts: false,
    });
    expect(problems["no-name"]).toBe("");
    expect(problems["no-description"]).toMatch(/description is missing/);
    expect(problems.Bad_Name).toMatch(/not valid/);
    expect(problems["bad-yaml"]).toMatch(/not valid YAML/);
    expect(problems.plain).toMatch(/no front matter/);
    expect(problems.other).toMatch(/differs from the name of its folder/);
    expect((await find("with-when"))?.description).toBe("About with-when. When pods crash.");
  });

  it("finds skills one level down, in a folder that groups them, and leaves hidden folders out", async () => {
    await skillIn(join(folder, "synced"), "from-claude-ai");
    await skillIn(join(folder, ".hidden"), "secret");

    expect((await listed()).map((skill) => skill.name)).toEqual(["from-claude-ai"]);
  });

  it("uses the first folder's skill of a name and says so of the later one", async () => {
    const second = join(home, ".agents", "skills");

    await skillIn(folder, "runbook");
    await skillIn(second, "runbook");

    const [first, later] = await library.list([folder, second]);

    expect(first.skills[0].problems).toEqual([]);
    expect(later.skills[0].problems[0]).toMatch(/comes first/);
  });

  it("says a folder that does not exist is not found", async () => {
    expect(await library.list([join(base, "nowhere")])).toEqual([
      { path: join(base, "nowhere"), exists: false, skills: [], more: 0 },
    ]);
  });

  it("reads at most so many skills of a folder and counts the rest", async () => {
    for (let index = 0; index < maxUserSkillsPerFolder + 3; index += 1) {
      await skillIn(folder, `skill-${index}`);
    }

    const [entry] = await library.list([folder]);

    expect(entry.skills).toHaveLength(maxUserSkillsPerFolder);
    expect(entry.more).toBe(3);
  });

  it("does not use a SKILL.md larger than 64 KiB", async () => {
    await skillIn(folder, "huge", text("huge", "x".repeat(70 * 1024)));

    expect((await find("huge"))?.problems[0]).toMatch(/larger than 64 KiB/);
  });

  it("does not open a SKILL.md that is not a plain file", async () => {
    await mkdir(join(folder, "odd", "SKILL.md"), { recursive: true });

    expect((await listed()).map((skill) => skill.name)).not.toContain("odd");
  });

  it("marks a skill with scripts or shell commands", async () => {
    await skillIn(folder, "with-folder");
    await write(join(folder, "with-folder", "scripts", "run.sh"), "echo hi\n");
    await skillIn(folder, "with-block", text("with-block", "```bash\nkubectl get pods\n```\n"));
    await skillIn(folder, "with-reference", text("with-reference", "Run scripts/check.py first.\n"));
    await skillIn(folder, "with-injection", text("with-injection", "Context: !`git status`\n"));
    await skillIn(folder, "prose", text("prose", "```yaml\nkind: Pod\n```\n"));

    const scripts = Object.fromEntries((await listed()).map((skill) => [skill.name, skill.scripts]));

    expect(scripts).toEqual({
      "with-folder": true,
      "with-block": true,
      "with-reference": true,
      "with-injection": true,
      prose: false,
    });
  });

  it("reads a skill's text and its files on demand", async () => {
    await skillIn(folder, "runbook", text("runbook", "See references/restart.md.\n"));
    await write(join(folder, "runbook", "references", "restart.md"), "Restart the frontend first.\n");
    await write(join(folder, "runbook", ".git", "config"), "hidden\n");

    const skill = (await find("runbook")) as UserSkillSummary;

    expect(await library.read(skill)).toEqual({
      text: text("runbook", "See references/restart.md.\n"),
      files: ["references/restart.md"],
    });
    expect(await library.readFile(skill, "references/restart.md")).toBe("Restart the frontend first.\n");
  });

  describe("confinement", () => {
    let outside: string;

    beforeEach(async () => {
      outside = join(base, "outside");
      await write(join(outside, "secret.txt"), "secret\n");
      await skillIn(outside, "elsewhere");
      await skillIn(folder, "runbook");
      await skillIn(folder, "other");
      await write(join(folder, "other", "notes.md"), "other's notes\n");
    });

    it("does not read a file above the skill's folder, a hidden one, or SKILL.md as a file", async () => {
      const skill = (await find("runbook")) as UserSkillSummary;

      await expect(library.readFile(skill, "../other/notes.md")).rejects.toThrow(/no file/);
      await expect(library.readFile(skill, "/etc/hostname")).rejects.toThrow(/no file/);
      await expect(library.readFile(skill, ".git/config")).rejects.toThrow(/no file/);
      await expect(library.readFile(skill, "SKILL.md")).rejects.toThrow(/no file/);
    });

    it("does not read through a link out of the skill's folder, even to another skill", async () => {
      await symlink(join(outside, "secret.txt"), join(folder, "runbook", "secret.txt"));
      await symlink(join(folder, "other", "notes.md"), join(folder, "runbook", "notes.md"));

      const skill = (await find("runbook")) as UserSkillSummary;

      await expect(library.readFile(skill, "secret.txt")).rejects.toThrow(/links outside the skill's folder/);
      await expect(library.readFile(skill, "notes.md")).rejects.toThrow(/links outside the skill's folder/);
      expect((await library.read(skill)).files).toEqual([]);
    });

    it("lists a skill folder or SKILL.md that links out as a problem, and reads neither", async () => {
      await symlink(join(outside, "elsewhere"), join(folder, "linked-folder"));
      await mkdir(join(folder, "linked-file"));
      await symlink(join(outside, "elsewhere", "SKILL.md"), join(folder, "linked-file", "SKILL.md"));

      const linkedFolder = (await find("linked-folder")) as UserSkillSummary;

      expect(linkedFolder.problems[0]).toMatch(/links outside/);
      expect(linkedFolder.description).toBe("");
      expect((await find("linked-file"))?.problems[0]).toMatch(/links outside its folder/);
      await expect(library.read(linkedFolder)).rejects.toThrow(/links outside/);
    });

    it("follows a link inside the skill's folder, and a listed folder that is itself a link", async () => {
      const linkedRoot = join(base, "linked-root");

      await symlink(folder, linkedRoot);
      await write(join(folder, "runbook", "docs", "restart.md"), "Restart it.\n");
      await symlink(join(folder, "runbook", "docs"), join(folder, "runbook", "references"));

      const skill = (await listed([linkedRoot])).find((candidate) => candidate.name === "runbook") as UserSkillSummary;

      expect(skill.problems).toEqual([]);
      expect((await library.read(skill)).text).toBe(text("runbook"));
      expect(await library.readFile(skill, "references/restart.md")).toBe("Restart it.\n");
    });
  });

  it("caches a listing until it is told the folders changed, which the signature tells", async () => {
    await skillIn(folder, "runbook");

    const before = await library.signature([folder]);

    expect((await listed()).map((skill) => skill.name)).toEqual(["runbook"]);

    await skillIn(folder, "added");

    expect((await listed()).map((skill) => skill.name)).toEqual(["runbook"]);
    expect(await library.signature([folder])).not.toBe(before);

    library.invalidate();

    expect((await listed()).map((skill) => skill.name)).toEqual(["added", "runbook"]);
  });
});
