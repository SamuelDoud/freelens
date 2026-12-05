/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { waitFor } from "@testing-library/react";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import { SkillsPanel } from "./skills-panel";

import type { SkillsOverview } from "../common/channels";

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
  let render: ReturnType<typeof renderFor>;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(requestFromChannelInjectionToken, () => (async () => overview) as never);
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
});
