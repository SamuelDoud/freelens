/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * Where a skill of the user applies, from the most general to the most specific: every chat, the
 * chats opened in a pane of one multiview, the chats on one cluster.
 */
export type SkillScope =
  | { readonly kind: "global" }
  | { readonly kind: "multiview"; readonly id: string; readonly name: string }
  | { readonly kind: "cluster"; readonly id: string; readonly name: string };

export type SkillScopeKind = SkillScope["kind"];

/**
 * Where a skill a chat can read comes from: a scope's folder, Freelens itself, a ConfigMap of the
 * cluster, or one of the user's own skill folders ("Use my skills").
 */
export type SkillOrigin = SkillScopeKind | "builtin" | "shared" | "user";

/** The context of a chat: its cluster, and the multiview it was opened in, if any. */
export interface SkillContext {
  readonly cluster: { readonly id: string; readonly name: string };
  readonly multiview?: { readonly id: string; readonly name: string };
}

export const globalScope: SkillScope = { kind: "global" };

export const scopeKey = (scope: SkillScope): string =>
  scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;

export const scopeLabel = (scope: SkillScope): string =>
  scope.kind === "global" ? "Global" : scope.kind === "multiview" ? `Multiview ${scope.name}` : `Cluster ${scope.name}`;

/** The scopes of a chat, from the most general to the most specific. */
export const scopesOf = (context: SkillContext): SkillScope[] => [
  globalScope,
  ...(context.multiview ? [{ kind: "multiview" as const, ...context.multiview }] : []),
  { kind: "cluster", ...context.cluster },
];

/** The scope of a chat that a scope kind names, when the chat has it. */
export const scopeOfKind = (context: SkillContext, kind: string): SkillScope | undefined =>
  scopesOf(context).find((scope) => scope.kind === kind);

/** What the views and the agents see of a skill. */
export interface SkillSummary {
  readonly name: string;
  readonly description: string;
  readonly origin: SkillOrigin;
  /** The scope's label, or "Built in", "Yours", or the ConfigMap it is shared in. */
  readonly label: string;
  /** Where an imported or shared skill came from. */
  readonly source?: string;
  /** When and from what it was last updated, as it records itself. */
  readonly updated?: string;
  readonly updatedFrom?: string;
  /** Whether it has sections that "Generate skill" wrote. */
  readonly generated: boolean;
  readonly problems: readonly string[];
  /** A shared skill: whether the user trusts this content of it. */
  readonly trust?: "trusted" | "untrusted" | "changed";
  /** How the cluster changed since its generated sections were written, when it did. */
  readonly drift?: string;
}

/**
 * The order in which skills of the same name replace each other: a later origin wins. Every skill
 * of Freelens wins over one of the user's own skill folders, which were written for other agents.
 */
const layerOrder: readonly SkillOrigin[] = ["user", "builtin", "global", "multiview", "shared", "cluster"];

/**
 * The skills a chat gets: valid ones, shared ones only when trusted, and of each name only the one
 * of the most specific origin, so that a cluster's skill replaces a global one of the same name.
 */
export function layerSkills(skills: readonly SkillSummary[]): SkillSummary[] {
  const byName = new Map<string, SkillSummary>();
  const usable = skills
    .filter((skill) => skill.problems.length === 0 && (skill.origin !== "shared" || skill.trust === "trusted"))
    .sort((a, b) => layerOrder.indexOf(a.origin) - layerOrder.indexOf(b.origin));

  for (const skill of usable) {
    byName.set(skill.name, skill);
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
