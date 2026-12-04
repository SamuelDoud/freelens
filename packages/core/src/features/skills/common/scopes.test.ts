/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { skillInstructions } from "./instructions";
import { proposedSkillText } from "./proposals";
import { layerSkills, scopeOfKind, scopesOf } from "./scopes";

import type { SkillSummary } from "./scopes";

const summary = (name: string, origin: SkillSummary["origin"], changes: Partial<SkillSummary> = {}): SkillSummary => ({
  name,
  description: `${name} from ${origin}`,
  origin,
  label: origin,
  generated: false,
  problems: [],
  ...changes,
});

const context = { cluster: { id: "c1", name: "prod" }, multiview: { id: "m1", name: "fleet" } };

describe("skill scopes", () => {
  it("layers from general to specific: of each name the most specific skill wins", () => {
    const layered = layerSkills([
      summary("runbook", "cluster"),
      summary("runbook", "global"),
      summary("naming", "global"),
      summary("naming", "multiview"),
      summary("write-freelens-check", "builtin"),
      summary("write-freelens-check", "global"),
    ]);

    expect(layered.map((skill) => `${skill.name}:${skill.origin}`)).toEqual([
      "naming:multiview",
      "runbook:cluster",
      "write-freelens-check:global",
    ]);
  });

  it("leaves out invalid skills, and shared ones the user does not trust in their current content", () => {
    const layered = layerSkills([
      summary("broken", "global", { problems: ["no description"] }),
      summary("team", "shared", { trust: "untrusted" }),
      summary("changed", "shared", { trust: "changed" }),
      summary("trusted", "shared", { trust: "trusted" }),
    ]);

    expect(layered.map((skill) => skill.name)).toEqual(["trusted"]);
  });

  it("gives a chat in a multiview three scopes, and one outside it two", () => {
    expect(scopesOf(context).map((scope) => scope.kind)).toEqual(["global", "multiview", "cluster"]);
    expect(scopesOf({ cluster: context.cluster }).map((scope) => scope.kind)).toEqual(["global", "cluster"]);
    expect(scopeOfKind({ cluster: context.cluster }, "multiview")).toBeUndefined();
  });

  it("lists names and descriptions in the instructions, never bodies, and caps the list", () => {
    const many = Array.from({ length: 70 }, (_, index) => summary(`skill-${index}`, "global"));
    const text = skillInstructions(context, many);

    expect(text).toContain("read_skill(name)");
    expect(text).toContain('the multiview "fleet"');
    expect(text).toContain("skill-0 (global): skill-0 from global");
    expect(text).toContain("10 more are not listed");
  });
});

describe("proposed skill text", () => {
  const current = "---\nname: runbook\ndescription: Restarts.\n---\n\nRestart with care.\n";

  it("takes a whole new SKILL.md, or a body that keeps the front matter", () => {
    expect(proposedSkillText("runbook", current, { content: current.replace("care", "caution") })).toEqual({
      text: current.replace("care", "caution"),
    });
    expect(proposedSkillText("runbook", current, { content: "New body" })).toEqual({
      text: "---\nname: runbook\ndescription: Restarts.\n---\n\nNew body\n",
    });
  });

  it("applies replacements that occur once, and refuses ambiguous or missing ones", () => {
    expect(proposedSkillText("runbook", current, { edits: [{ old: "care", new: "caution" }] })).toEqual({
      text: current.replace("care", "caution"),
    });
    expect(proposedSkillText("runbook", current, { edits: [{ old: "nowhere", new: "x" }] })).toMatchObject({
      error: expect.stringMatching(/exactly once/),
    });
  });

  it("refuses an invalid result, a change of nothing, and a new skill without a description", () => {
    expect(proposedSkillText("runbook", current, { content: "---\nname: other\ndescription: x\n---\n" })).toMatchObject(
      {
        error: expect.stringMatching(/differs from the name/),
      },
    );
    expect(proposedSkillText("runbook", current, { content: current })).toMatchObject({
      error: "The change changes nothing.",
    });
    expect(proposedSkillText("new-one", undefined, { content: "Body" })).toMatchObject({
      error: expect.stringMatching(/description/),
    });
    expect(proposedSkillText("new-one", undefined, { content: "Body", description: "A new one." })).toHaveProperty(
      "text",
    );
  });
});
