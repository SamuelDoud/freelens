/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSkill, skillMetadataKeys } from "../common/skill-document";
import { SkillsFolderWatcher } from "./skills-folder-watcher";
import { SkillsLibrary, scopeMarkerFile } from "./skills-library";

import type { SkillScope } from "../common/scopes";

const text = (name: string, body = "Body\n") => `---\nname: ${name}\ndescription: About ${name}.\n---\n\n${body}`;
const you = { author: "you", reason: "test" };

/** A zip archive with stored and deflated entries, as common tools write it (no checksums checked). */
const zip = (files: Record<string, string>) => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [index, [path, content]] of Object.entries(files).entries()) {
    const name = Buffer.from(path);
    const raw = Buffer.from(content);
    const deflate = index % 2 === 0;
    const data = deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }

  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, end]);
};

describe("SkillsLibrary", () => {
  let root: string;
  let library: SkillsLibrary;
  let clock: number;
  const cluster: SkillScope = { kind: "cluster", id: "abc123", name: "Prod EU" };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "skills-"));
    clock = Date.parse("2026-12-04T10:00:00Z");
    library = new SkillsLibrary(
      () => join(root, "skills"),
      () => new Date((clock += 1000)),
    );
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it("keeps each scope in its own plain folder, a cluster's named after it and marked with its id", async () => {
    await library.write({ kind: "global" }, "naming", text("naming"), you);
    await library.write(cluster, "runbook", text("runbook"), you);

    expect(await readFile(join(root, "skills/global/naming/SKILL.md"), "utf8")).toBe(text("naming"));
    expect(await readFile(join(root, "skills/cluster/prod-eu/runbook/SKILL.md"), "utf8")).toBe(text("runbook"));
    expect(JSON.parse(await readFile(join(root, "skills/cluster/prod-eu", scopeMarkerFile), "utf8"))).toEqual({
      ids: ["abc123"],
    });
  });

  it("finds a cluster's folder by its id after the folder or the cluster is renamed", async () => {
    await library.write(cluster, "runbook", text("runbook"), you);
    await rename(join(root, "skills/cluster/prod-eu"), join(root, "skills/cluster/production"));

    expect((await library.list({ ...cluster, name: "renamed" })).map((skill) => skill.name)).toEqual(["runbook"]);
  });

  it("adopts a folder written by hand, or cloned from Git, by the cluster's name", async () => {
    await mkdir(join(root, "skills/cluster/prod-eu/team-map"), { recursive: true });
    await writeFile(join(root, "skills/cluster/prod-eu/team-map/SKILL.md"), text("team-map"));

    expect((await library.list(cluster)).map((skill) => skill.name)).toEqual(["team-map"]);
    expect(await library.list({ kind: "cluster", id: "other", name: "staging" })).toEqual([]);
  });

  it("gives clusters whose names collapse to one folder name different folders", async () => {
    const first: SkillScope = { kind: "cluster", id: "id-1", name: "Prod!" };
    const second: SkillScope = { kind: "cluster", id: "id-2", name: "prod" };

    await library.write(first, "runbook", text("runbook", "first\n"), you);
    await library.write(second, "runbook", text("runbook", "second\n"), you);

    expect((await readdir(join(root, "skills/cluster"))).sort()).toEqual(["prod", "prod-2"]);
    expect((await library.read(first, "runbook"))?.text).toContain("first");
    expect((await library.read(second, "runbook"))?.text).toContain("second");
  });

  it("keeps a scope whose id is a path inside the skills folder, in its folder and in the trash", async () => {
    const hostile: SkillScope = { kind: "cluster", id: "../../x", name: "" };

    await library.write(hostile, "runbook", text("runbook"), you);
    await library.remove(hostile, "runbook", you);

    expect(await readdir(join(root, "skills"))).toEqual([".trash", "cluster"]);
    expect(await readdir(join(root, "skills/cluster"))).toHaveLength(1);
    expect((await readdir(join(root, "skills/.trash")))[0]).not.toContain("/");
    expect(await library.list(hostile)).toEqual([]);
  });

  it("records every change, an edit outside Freelens included, and undoes and restores them", async () => {
    await library.write(cluster, "runbook", text("runbook", "one\n"), you);
    await library.write(cluster, "runbook", text("runbook", "two\n"), { author: "agent", reason: "learned" });
    await writeFile(join(root, "skills/cluster/prod-eu/runbook/SKILL.md"), text("runbook", "three\n"));
    await library.write(cluster, "runbook", text("runbook", "four\n"), you);

    const history = await library.history(cluster, "runbook");

    expect(history.map((version) => version.author)).toEqual(["you", "outside Freelens", "agent", "you"]);
    expect(history[1]).toMatchObject({ before: text("runbook", "two\n"), after: text("runbook", "three\n") });

    await library.undo(cluster, "runbook", "you");
    expect((await library.read(cluster, "runbook"))?.text).toBe(text("runbook", "three\n"));

    await library.restore(cluster, "runbook", history[3].id, "you");
    expect((await library.read(cluster, "runbook"))?.text).toBe(text("runbook", "one\n"));
  });

  it("records twenty parallel writes as twenty versions, each starting where the one before ended", async () => {
    await library.write(cluster, "runbook", text("runbook", "0\n"), you);
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        library.write(cluster, "runbook", text("runbook", `${index + 1}\n`), { author: "you", reason: `${index}` }),
      ),
    );

    const history = (await library.history(cluster, "runbook")).reverse();

    expect(history).toHaveLength(21);
    expect(new Set(history.map((version) => version.id)).size).toBe(21);
    history.slice(1).forEach((version, index) => expect(version.before).toBe(history[index].after));
    expect((await library.read(cluster, "runbook"))?.text).toBe(history[20].after);
  });

  it("lists a skill of 50 MB by its head, with a problem, and refuses to open it for editing", async () => {
    await mkdir(join(root, "skills/global/huge"), { recursive: true });

    const file = await open(join(root, "skills/global/huge/SKILL.md"), "w");

    await file.write(text("huge"));
    await file.truncate(50 * 1024 * 1024);
    await file.close();

    const started = Date.now();
    const [listed] = await library.list({ kind: "global" });

    expect(Date.now() - started).toBeLessThan(1000);
    expect(listed.name).toBe("huge");
    expect(listed.text.length).toBeLessThanOrEqual(64 * 1024 + 1);
    expect(listed.problem).toMatch(/larger than 64 KiB/);
    await expect(library.read({ kind: "global" }, "huge")).rejects.toThrow(/too large to edit/);
    await expect(library.write({ kind: "global" }, "huge", text("huge", "x"), you)).rejects.toThrow(
      /too large to edit/,
    );
  });

  it("moves a deleted skill to the trash, and undoing its creation deletes it", async () => {
    await library.write({ kind: "global" }, "naming", text("naming"), you);
    await library.undo({ kind: "global" }, "naming", "you");

    expect(await library.read({ kind: "global" }, "naming")).toBeUndefined();
    expect(await readdir(join(root, "skills/.trash/global"))).toHaveLength(1);
  });

  it("reads a skill's other files, never outside its folder", async () => {
    await library.write(cluster, "runbook", text("runbook"), you);
    await mkdir(join(root, "skills/cluster/prod-eu/runbook/references"));
    await writeFile(join(root, "skills/cluster/prod-eu/runbook/references/restart.md"), "Restart steps");

    expect(await library.files(cluster, "runbook")).toEqual(["references/restart.md"]);
    expect(await library.readSkillFile(cluster, "runbook", "references/restart.md")).toBe("Restart steps");
    await expect(library.readSkillFile(cluster, "runbook", "../../../global/x")).rejects.toThrow(/no file/);
    await expect(library.readSkillFile(cluster, "runbook", ".history/000001.json")).rejects.toThrow(/no file/);
    await expect(library.readSkillFile(cluster, "runbook", "/etc/passwd")).rejects.toThrow(/no file/);
  });

  describe.skipIf(process.platform === "win32")("links that leave the skills folder", () => {
    let outside: string;
    const victim = () => join(outside, "victim.txt");
    const runbook = () => join(root, "skills/cluster/prod-eu/runbook");

    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), "skills-outside-"));
      await writeFile(victim(), "keep");
      await library.write(cluster, "runbook", text("runbook"), you);
    });

    afterEach(() => rm(outside, { recursive: true, force: true }));

    it("are not followed to read a reference, but a link inside the folder is", async () => {
      await mkdir(join(runbook(), "references"));
      await writeFile(join(runbook(), "references/real.md"), "Inside");
      await symlink(victim(), join(runbook(), "references/linked.md"));
      await symlink(join(runbook(), "references/real.md"), join(runbook(), "references/alias.md"));
      await symlink(outside, join(runbook(), "linked-dir"));

      await expect(library.readSkillFile(cluster, "runbook", "references/linked.md")).rejects.toThrow(/outside/);
      await expect(library.readSkillFile(cluster, "runbook", "linked-dir/victim.txt")).rejects.toThrow(/outside/);
      expect(await library.readSkillFile(cluster, "runbook", "references/alias.md")).toBe("Inside");
    });

    it("make a linked SKILL.md a problem of the skill that is neither read nor written", async () => {
      await rm(join(runbook(), "SKILL.md"));
      await symlink(victim(), join(runbook(), "SKILL.md"));

      const [listed] = await library.list(cluster);

      expect(listed.problem).toMatch(/link/);
      await expect(library.read(cluster, "runbook")).rejects.toThrow(/link/);
      await expect(library.write(cluster, "runbook", text("runbook", "new\n"), you)).rejects.toThrow(/link/);
      expect(await readFile(victim(), "utf8")).toBe("keep");
    });

    it("are not written through by a history folder, a version file or a scope marker", async () => {
      await rm(join(runbook(), ".history"), { recursive: true });
      await symlink(outside, join(runbook(), ".history"));
      await expect(library.write(cluster, "runbook", text("runbook", "two\n"), you)).rejects.toThrow(/link/);
      expect((await readdir(outside)).sort()).toEqual(["victim.txt"]);
      expect(await readFile(join(runbook(), "SKILL.md"), "utf8")).toBe(text("runbook"));

      await rm(join(runbook(), ".history"));
      await mkdir(join(runbook(), ".history"));
      await symlink(victim(), join(runbook(), ".history/000001.json"));
      await library.write(cluster, "runbook", text("runbook", "three\n"), you);
      expect(await readFile(victim(), "utf8")).toBe("keep");

      const marker = join(root, "skills/cluster/prod-eu", scopeMarkerFile);

      await rm(marker);
      await symlink(victim(), marker);
      await expect(
        library.write({ ...cluster, id: "other" }, "runbook", text("runbook", "four\n"), you),
      ).rejects.toThrow(/link/);
      expect(await readFile(victim(), "utf8")).toBe("keep");
    });
  });

  it("imports a folder, a SKILL.md and a zip archive, recording where each came from", async () => {
    const source = join(root, "source");

    await mkdir(join(source, "pdf/references"), { recursive: true });
    await writeFile(join(source, "pdf/SKILL.md"), text("pdf"));
    await writeFile(join(source, "pdf/references/forms.md"), "Forms");
    await writeFile(join(source, "SKILL.md"), text("loose"));
    await writeFile(
      join(source, "archive.zip"),
      zip({ "zipped/SKILL.md": text("zipped"), "zipped/references/a.md": "A" }),
    );

    expect((await library.importFrom({ kind: "global" }, join(source, "pdf"), "you")).name).toBe("pdf");
    expect((await library.importFrom({ kind: "global" }, join(source, "SKILL.md"), "you")).name).toBe("loose");
    expect((await library.importFrom({ kind: "global" }, join(source, "archive.zip"), "you")).name).toBe("zipped");

    expect(await library.files({ kind: "global" }, "pdf")).toEqual(["references/forms.md"]);
    expect(await library.readSkillFile({ kind: "global" }, "zipped", "references/a.md")).toBe("A");

    const imported = parseSkill((await library.read({ kind: "global" }, "pdf"))!.text);

    expect(imported.frontMatter.metadata[skillMetadataKeys.source]).toMatch(/^imported from pdf on /);
  });

  describe.skipIf(process.platform === "win32")("importing", () => {
    let outside: string;

    beforeEach(async () => {
      outside = await mkdtemp(join(tmpdir(), "skills-outside-"));
      await writeFile(join(outside, "secret.txt"), "keep");
    });

    afterEach(() => rm(outside, { recursive: true, force: true }));

    it("a folder leaves its links out, and says how many", async () => {
      const source = join(root, "source/pdf");

      await mkdir(join(source, "references"), { recursive: true });
      await writeFile(join(source, "SKILL.md"), text("pdf"));
      await writeFile(join(source, "references/forms.md"), "Forms");
      await symlink(join(outside, "secret.txt"), join(source, "references/linked.md"));
      await symlink(outside, join(source, "linked-dir"));

      const imported = await library.importFrom({ kind: "global" }, source, "you");

      expect(imported).toEqual({ name: "pdf", linksLeftOut: 2 });
      expect(await library.files({ kind: "global" }, "pdf")).toEqual(["references/forms.md"]);
      expect(await readdir(join(root, "skills/global/pdf"))).not.toContain("linked-dir");
    });

    it("into a skill that holds a link is refused, and writes nothing through it", async () => {
      await library.write({ kind: "global" }, "pdf", text("pdf"), you);
      await symlink(outside, join(root, "skills/global/pdf/references"));

      const source = join(root, "source/pdf");

      await mkdir(join(source, "references"), { recursive: true });
      await writeFile(join(source, "SKILL.md"), text("pdf"));
      await writeFile(join(source, "references/forms.md"), "Forms");
      await writeFile(join(root, "pdf.zip"), zip({ "pdf/SKILL.md": text("pdf"), "pdf/references/z.md": "Z" }));

      await expect(library.importFrom({ kind: "global" }, source, "you")).rejects.toThrow(/link/);
      await expect(library.importFrom({ kind: "global" }, join(root, "pdf.zip"), "you")).rejects.toThrow(/link/);
      expect(await readdir(outside)).toEqual(["secret.txt"]);
    });

    it("a zip archive never writes outside the skill's folder", async () => {
      await writeFile(
        join(root, "evil.zip"),
        zip({ "evil/SKILL.md": text("evil"), "evil/../../outside.txt": "x", "evil/C:x": "y", "/abs.txt": "z" }),
      );

      expect(await library.importFrom({ kind: "global" }, join(root, "evil.zip"), "you")).toMatchObject({
        name: "evil",
      });
      expect(await readdir(join(root, "skills/global"))).toEqual(["evil"]);
      expect(await library.files({ kind: "global" }, "evil")).toEqual([]);
    });
  });

  it("refuses to import a skill whose front matter is an alias bomb, or too large", async () => {
    const bomb = `---\nname: bomb\ndescription: x\na: &a [1, 2]\nb: [*a, *a]\n---\n\nBody\n`;

    await writeFile(join(root, "bomb.zip"), zip({ "bomb/SKILL.md": bomb }));
    await expect(library.importFrom({ kind: "global" }, join(root, "bomb.zip"), "you")).rejects.toThrow(/aliases/);
    await writeFile(join(root, "big.zip"), zip({ "big/SKILL.md": text("big", "x".repeat(70 * 1024)) }));
    await expect(library.importFrom({ kind: "global" }, join(root, "big.zip"), "you")).rejects.toThrow(/larger than/);
    expect(await library.list({ kind: "global" })).toEqual([]);
  });

  it("changes its signature when a skill changes, so that the poller notices", async () => {
    await library.write({ kind: "global" }, "naming", text("naming"), you);

    const changes = vi.fn();
    const watcher = new SkillsFolderWatcher(() => library.signature(), changes, 60_000);

    await watcher.check();
    await watcher.check();
    expect(changes).not.toHaveBeenCalled();

    await writeFile(join(root, "skills/global/naming/SKILL.md"), text("naming", "A longer body than before\n"));
    await watcher.check();
    expect(changes).toHaveBeenCalledTimes(1);
  });
});
