/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { fireEvent, waitFor } from "@testing-library/react";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import { SkillsPanel } from "./skills-panel";

import type { SkillsAction, SkillsOverview } from "../common/channels";
import type { UserSkillsOverview } from "../common/user-skills";

const skill = (name: string) => ({
  name,
  description: `about ${name}`,
  origin: "cluster" as const,
  label: "Cluster alpha",
  generated: false,
  problems: [],
});

const overviewWith = (skills: ReturnType<typeof skill>[]): SkillsOverview =>
  ({
    folder: "/skills",
    refreshInterval: "off",
    scopes: [
      {
        key: "cluster:c1",
        label: "Cluster alpha",
        scope: { kind: "cluster", id: "c1", name: "alpha" },
        skills,
        autoUpdate: false,
      },
    ],
    builtIn: [{ ...skill("generate-freelens-skill"), origin: "builtin" as const, label: "Built in" }],
    shared: [],
    proposals: [],
  }) as unknown as SkillsOverview;

describe("<SkillsPanel/>", () => {
  let overview: SkillsOverview;
  let actions: SkillsAction[];
  let render: ReturnType<typeof renderFor>;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    actions = [];
    di.override(
      requestFromChannelInjectionToken,
      () =>
        (async (channel: { id: string }, request: unknown) => {
          if (channel.id === "skills:action") {
            actions.push(request as SkillsAction);

            return { ok: true };
          }

          return overview;
        }) as never,
    );
    render = renderFor(di);
    vi.useRealTimers();
  });

  it("says what skills are for and how to add one when the user has none, without listing built-in ones", async () => {
    overview = overviewWith([]);

    const result = render(<SkillsPanel context={{ clusterId: "c1" }} onGenerate={() => {}} />);

    await waitFor(() => expect(result.getByTestId("skills-empty")).toBeInTheDocument());
    expect(result.getByTestId("skills-empty")).toHaveTextContent(/New.*import.*Generate skill/);
    expect(result.queryByText(/Agents here get/)).not.toBeInTheDocument();
    expect(result.getByTestId("skills-generate-cluster")).toBeInTheDocument();
  });

  it("shows no summary and no empty state when the user has skills", async () => {
    overview = overviewWith([skill("runbook")]);

    const result = render(<SkillsPanel context={{ clusterId: "c1" }} />);

    await waitFor(() => expect(result.getByTestId("skill-runbook")).toBeInTheDocument());
    expect(result.queryByTestId("skills-empty")).not.toBeInTheDocument();
    expect(result.queryByTestId("skills-active")).not.toBeInTheDocument();
  });

  it("keeps the built-in skills in a collapsed section", async () => {
    overview = overviewWith([skill("runbook")]);

    const result = render(<SkillsPanel context={{ only: "global" }} />);

    const section = await waitFor(() => result.getByTestId("skills-built-in"));

    expect(section).not.toHaveAttribute("open");
    expect(section).toHaveTextContent("generate-freelens-skill");
  });

  describe("Yours", () => {
    const userSkill = (name: string, extra: Record<string, unknown> = {}) => ({
      ...skill(name),
      origin: "user" as const,
      label: "Yours",
      folder: "/home/me/.claude/skills",
      path: `/home/me/.claude/skills/${name}`,
      scripts: false,
      ...extra,
    });
    const withUser = (user: UserSkillsOverview) => ({ ...overviewWith([skill("runbook")]), user }) as SkillsOverview;

    it("shows the switch off and the folders, with the suggestions to add, and lists no skills while off", async () => {
      overview = withUser({
        enabled: false,
        folders: [{ path: "/home/me/.claude/skills", exists: true, skills: [], more: 0 }],
        suggestions: ["/home/me/.agents/skills"],
        home: "/home/me",
      });

      const result = render(<SkillsPanel context={{ clusterId: "c1" }} />);
      const section = await waitFor(() => result.getByTestId("skills-user"));

      expect(section.querySelector("input[role=switch]")).not.toBeChecked();
      expect(section).toHaveTextContent("Use my skills");
      expect(section).toHaveTextContent("~/.claude/skills");
      expect(section).not.toHaveTextContent(/\d skills?/);

      fireEvent.click(result.getByText("+ ~/.agents/skills"));
      fireEvent.click(result.getByText("Use my skills"));
      fireEvent.click(result.getByText("Remove"));

      expect(actions).toEqual([
        { type: "user-skills", folders: ["/home/me/.claude/skills", "/home/me/.agents/skills"] },
        { type: "user-skills", enabled: true },
        { type: "user-skills", folders: [] },
      ]);
    });

    it("lists the skills of each folder, read-only, with scripts, replaced ones and problems marked", async () => {
      overview = withUser({
        enabled: true,
        folders: [
          {
            path: "/home/me/.claude/skills",
            exists: true,
            skills: [
              userSkill("deploy-checklist", { scripts: true }),
              userSkill("runbook"),
              userSkill("broken", { problems: ["The field description is missing: agents choose a skill by it."] }),
            ],
            more: 0,
          },
          { path: "/srv/team-skills", exists: false, skills: [], more: 0 },
        ],
        suggestions: [],
        home: "/home/me",
      });

      const result = render(<SkillsPanel context={{ clusterId: "c1" }} />);
      const deploy = await waitFor(() => result.getByTestId("user-skill-deploy-checklist"));

      expect(result.getByTestId("skills-user").querySelector("input[role=switch]")).toBeChecked();
      expect(result.getByTestId("skills-user")).toHaveTextContent("3 skills");
      expect(deploy).toHaveTextContent("scripts not run");
      expect(deploy).toHaveTextContent("about deploy-checklist");
      expect(result.getByTestId("user-skill-runbook")).toHaveTextContent("replaced");
      expect(result.getByTestId("user-skill-broken")).toHaveTextContent("Not used: The field description is missing");
      expect(result.getByText("/srv/team-skills").parentElement).toHaveTextContent("not found");
      expect(result.queryByText("Save")).not.toBeInTheDocument();
    });
  });
});
