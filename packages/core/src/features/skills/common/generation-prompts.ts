/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { wrapClusterData } from "../../ai-chat/common/cluster-data";
import { generateSkillName } from "./built-in-skills";
import { scopeLabel } from "./scopes";

import type { SkillScope, SkillSummary } from "./scopes";

/** The skill "Generate skill" writes in each kind of scope. */
export const generatedSkillNames: Readonly<Record<SkillScope["kind"], string>> = {
  global: "fleet-conventions",
  multiview: "multiview-overview",
  cluster: "cluster-overview",
};

/** What the button says it does, for each kind of scope. */
export const generateTooltips: Readonly<Record<SkillScope["kind"], string>> = {
  global: "An agent surveys your connected clusters and writes what they share, for you to review",
  multiview: "An agent surveys this multiview's clusters and writes a skill about them, for you to review",
  cluster: "An agent surveys this cluster and writes a skill about it, for you to review",
};

/** What "Generate skill" asks of the agent; the procedure is in the built-in skill, read on demand. */
export const generatePrompt = (scope: SkillScope): string => {
  const name = generatedSkillNames[scope.kind];
  const what =
    scope.kind === "global"
      ? "Call list_clusters, then survey every cluster connected in Freelens with survey_cluster, one call each. Keep only what holds across them: naming conventions, labels, the tools they share, and the differences worth knowing. If only one cluster is connected, say so in the skill and in your answer, and keep only what is unlikely to be that cluster's alone."
      : scope.kind === "multiview"
        ? `Survey each cluster of the multiview "${scope.name}" and describe them together.`
        : `Survey the cluster "${scope.name}".`;

  return `Generate the skill ${name} of the scope ${scope.kind} (${scopeLabel(scope)}). Read the built-in skill ${generateSkillName} with read_skill and follow it. ${what}`;
};

export const refreshPrompt = (scope: SkillScope, skill: SkillSummary): string =>
  [
    `Refresh the skill ${skill.name} of the scope ${scope.kind} (${scopeLabel(scope)}).`,
    `Read the built-in skill ${generateSkillName} and the skill ${skill.name} with read_skill, survey again, and propose with propose_skill_edit only the generated sections that changed.`,
    // The names in the drift are the cluster's: anyone who can create a namespace chooses them.
    skill.drift
      ? `What changed since it was written:\n${wrapClusterData(skill.drift, "changes of the cluster")}\n`
      : "It has not been refreshed for a while.",
    "If nothing it says is out of date, propose nothing and say so.",
  ].join(" ");
