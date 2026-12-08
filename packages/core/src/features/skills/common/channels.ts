/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { ClusterFingerprint } from "./drift";
import type { SkillProposal } from "./proposals";
import type { SkillScope, SkillScopeKind, SkillSummary } from "./scopes";
import type { UserSkillsOverview } from "./user-skills";

/** How often generated skills are refreshed while their cluster is connected. */
export type SkillRefreshInterval = "off" | "daily" | "weekly";

export const skillRefreshIntervals: readonly { readonly value: SkillRefreshInterval; readonly label: string }[] = [
  { value: "off", label: "Never" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

export interface ScopeOverview {
  readonly scope: SkillScope;
  readonly key: string;
  readonly label: string;
  /** The scope's folder, when it exists. */
  readonly directory?: string;
  /** Whether agents may save changes of generated sections without asking. */
  readonly autoUpdate: boolean;
  readonly skills: readonly SkillSummary[];
}

/** A skill shared in the cluster through a ConfigMap. */
export interface SharedSkillOverview extends SkillSummary {
  readonly namespace: string;
  readonly configMap: string;
  /** Its text, for the user to read before trusting it. */
  readonly text: string;
  /** The hash of its text, which trusting it records. */
  readonly hash: string;
}

export interface SkillsOverview {
  readonly folder: string;
  readonly refreshInterval: SkillRefreshInterval;
  readonly scopes: readonly ScopeOverview[];
  readonly builtIn: readonly SkillSummary[];
  readonly shared: readonly SharedSkillOverview[];
  /** The changes waiting for the user in these scopes. */
  readonly proposals: readonly SkillProposal[];
  /** "Use my skills", where the global skills are shown. */
  readonly user?: UserSkillsOverview;
}

/** What the overview is for: a cluster (and the multiview it is shown in), or one scope. */
export interface SkillsOverviewRequest {
  readonly clusterId?: string;
  readonly multiviewId?: string;
  /** Only this kind of scope of the context; for the settings pages. */
  readonly only?: SkillScopeKind;
}

export const skillsOverviewChannel = getRequestChannel<SkillsOverviewRequest, SkillsOverview>("skills:overview");

export interface SkillVersionView {
  readonly id: string;
  readonly time: string;
  readonly author: string;
  readonly reason: string;
  readonly diff: string;
  /** Whether it can be restored: a deletion cannot. */
  readonly restorable: boolean;
}

export interface SkillDetails {
  readonly text: string;
  readonly path: string;
  readonly files: readonly string[];
  readonly history: readonly SkillVersionView[];
}

export type SkillsAction =
  | { readonly type: "read"; readonly scope: SkillScope; readonly name: string }
  | { readonly type: "save"; readonly scope: SkillScope; readonly name: string; readonly text: string }
  | { readonly type: "create"; readonly scope: SkillScope; readonly name: string; readonly description: string }
  | { readonly type: "delete"; readonly scope: SkillScope; readonly name: string }
  | { readonly type: "undo"; readonly scope: SkillScope; readonly name: string }
  | { readonly type: "restore"; readonly scope: SkillScope; readonly name: string; readonly versionId: string }
  | { readonly type: "import"; readonly scope: SkillScope; readonly path: string }
  | { readonly type: "decide"; readonly proposalId: string; readonly approved: boolean }
  | { readonly type: "auto-update"; readonly scope: SkillScope; readonly enabled: boolean }
  | { readonly type: "folder"; readonly folder: string }
  | { readonly type: "refresh-interval"; readonly interval: SkillRefreshInterval }
  | { readonly type: "user-skills"; readonly enabled?: boolean; readonly folders?: readonly string[] }
  | { readonly type: "open-folder"; readonly scope?: SkillScope; readonly name?: string }
  | {
      readonly type: "trust";
      readonly clusterId: string;
      readonly namespace: string;
      readonly configMap: string;
      /** The hash of the text to trust; undefined to stop trusting it. */
      readonly hash?: string;
    };

export type SkillsActionResult =
  | { readonly ok: true; readonly details?: SkillDetails; readonly name?: string; readonly linksLeftOut?: number }
  | { readonly ok: false; readonly error: string };

export const skillsActionChannel = getRequestChannel<SkillsAction, SkillsActionResult>("skills:action");

/** The skills, their folder or the proposals changed: the views ask for their overview again. */
export const skillsChangedChannel = getMessageChannel<void>("skills:changed");

/** The multiview the main window shows, if any: a chat opened in one of its panes gets its skills. */
export const shownMultiViewChannel = getMessageChannel<{ readonly id: string } | null>("skills:shown-multiview");

/** A cluster frame's view of its cluster's shape, for telling generated skills that went out of date. */
export const clusterFingerprintChannel = getMessageChannel<{
  readonly clusterId: string;
  readonly fingerprint: ClusterFingerprint;
}>("skills:cluster-fingerprint");
