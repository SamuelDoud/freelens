/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { refreshPrompt } from "../common/generation-prompts";
import { scopeLabel } from "../common/scopes";
import { skillKey } from "./skills-service";

import type { SkillScope, SkillSummary } from "../common/scopes";
import type { SkillsService } from "./skills-service";

const hourMs = 60 * 60 * 1000;
const intervalMs = { daily: 24 * hourMs, weekly: 7 * 24 * hourMs } as const;
/** A skill is refreshed at most this often, even when its cluster keeps drifting. */
export const minRefreshGapMs = 12 * hourMs;
/** A cluster counts as connected while its frame reported its shape this recently. */
export const connectedWithinMs = 30 * 60 * 1000;

export interface BackgroundSkillRun {
  readonly cluster: { readonly id: string; readonly name: string };
  readonly multiview?: { readonly id: string; readonly name: string; readonly clusterIds: readonly string[] };
  readonly prompt: string;
}

export interface SkillRefresherDependencies {
  readonly service: SkillsService;
  /** Runs an agent turn without a chat view, through the chat host; settles when the turn ends. */
  readonly runInBackground: (run: BackgroundSkillRun) => Promise<void>;
  /** Whether the cluster's frame is open, where the survey runs. */
  readonly hasClusterFrame: (clusterId: string) => boolean;
  readonly clusterName: (clusterId: string) => string | undefined;
  readonly multiviewsWith: (
    clusterId: string,
  ) => readonly { id: string; name: string; clusterIds: readonly string[] }[];
  readonly now: () => number;
  readonly logInfo: (message: string) => void;
}

/**
 * Keeps generated skills current while their clusters are connected: a skill whose cluster drifted,
 * or that is older than the refresh interval, gets one background refresh at a time, whose change
 * waits for the user (or is saved, when its scope lets agents update generated sections).
 */
export class SkillRefresher {
  private running = false;

  constructor(private readonly dependencies: SkillRefresherDependencies) {}

  /** Starts the refresh of one skill that is due, if any; returns its name. */
  async tick(): Promise<string | undefined> {
    const { service } = this.dependencies;
    const interval = service.settings.refreshInterval;

    if (this.running || interval === "off") {
      return undefined;
    }

    for (const clusterId of service.connectedClusters(connectedWithinMs)) {
      const name = this.dependencies.clusterName(clusterId);

      if (!name || !this.dependencies.hasClusterFrame(clusterId)) continue;

      const runs: { scope: SkillScope; multiview?: BackgroundSkillRun["multiview"] }[] = [
        { scope: { kind: "cluster", id: clusterId, name } },
        ...this.dependencies.multiviewsWith(clusterId).map((multiview) => ({
          scope: { kind: "multiview" as const, id: multiview.id, name: multiview.name },
          multiview,
        })),
      ];

      for (const { scope, multiview } of runs) {
        for (const skill of await service.summaries(scope)) {
          if (!this.isDue(scope, skill, intervalMs[interval])) continue;

          service.markRefreshStarted(scope, skill.name);
          this.running = true;
          this.dependencies.logInfo(`[SKILLS]: refreshing ${skill.name} of ${scopeLabel(scope)}`);
          void this.dependencies
            .runInBackground({ cluster: { id: clusterId, name }, multiview, prompt: refreshPrompt(scope, skill) })
            .catch(() => undefined)
            .finally(() => {
              this.running = false;
            });

          return skill.name;
        }
      }
    }

    return undefined;
  }

  private isDue(scope: SkillScope, skill: SkillSummary, interval: number) {
    const { service, now } = this.dependencies;
    const key = skillKey(scope, skill.name);

    if (!skill.generated || skill.problems.length > 0) return false;
    if (now() - (service.settings.refreshed[key] ?? 0) < minRefreshGapMs) return false;
    if (service.pending([scope]).some((proposal) => proposal.skill === skill.name)) return false;

    const updated = skill.updated ? Date.parse(skill.updated) : 0;

    return Boolean(skill.drift) || now() - (Number.isNaN(updated) ? 0 : updated) >= interval;
  }
}
