/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import createStorageInjectable from "../../../renderer/utils/create-storage/create-storage.injectable";
import { defaultAiChatPreferences } from "../../ai-chat/common/preferences";
import { aiBackgroundRunChannel } from "../../ai-spending/common/state";
import { checkAuthoringGuide } from "../../cluster-checks/common/check-guide";
import checkStoresInjectable, { pageOnlyLists } from "../../cluster-checks/renderer/check-stores.injectable";
import clusterCheckFindingsInjectable from "../../cluster-checks/renderer/findings.injectable";
import testCheckInjectable from "../../cluster-checks/renderer/test-check.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { estimateTokens } from "../common/analysis";
import { buildSweepPrompt, parseProposals, sampleObject, suggestChecksSystemPrompt } from "../common/suggest-checks";
import checkModelInjectable from "./check-model.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ListName } from "../../cluster-checks/common/finding";
import type { CheckProposal, CheckSuggestions, ClusterSweep } from "../common/suggest-checks";

export interface CheckSuggester {
  readonly status: { get(): { readonly running: boolean; readonly message?: string } };
  readonly suggestions: { get(): CheckSuggestions | undefined };
  /** A one-off sweep of the cluster that proposes new checks, each tested against the cluster. */
  readonly run: () => Promise<void>;
  /** Drops a proposal once it is saved, shared or dismissed. */
  readonly dismiss: (name: string) => void;
}

const samplesPerKind = 2;
const maxSamples = 14;
const themesShown = 15;
const outputTokens = 4000;

const checkSuggesterInjectable = getInjectable({
  id: "check-suggester",
  instantiate: (di): CheckSuggester => {
    const stores = di.inject(checkStoresInjectable);
    const checks = di.inject(clusterCheckFindingsInjectable);
    const runner = di.inject(checkModelInjectable);
    const testCheck = di.inject(testCheckInjectable);
    const cluster = di.inject(hostedClusterInjectable);
    const state = di.inject(userPreferencesStateInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const storage = di.inject(createStorageInjectable)<CheckSuggestions | null>("ai_check_suggestions", null);
    const status = observable.box<{ running: boolean; message?: string }>({ running: false }, { deep: false });
    const suggestions = observable.box<CheckSuggestions | undefined>(storage.get() ?? undefined, { deep: false });
    const save = (next: CheckSuggestions) => {
      runInAction(() => suggestions.set(next));
      storage.set(next);
    };

    const sweep = async (): Promise<ClusterSweep> => {
      const lists = (Object.keys(stores) as ListName[]).filter((list) => !pageOnlyLists.has(list));
      const samples: ClusterSweep["samples"][number][] = [];

      for (const list of lists) {
        const items = stores[list].items as KubeObject[];

        for (const item of [items[0], items[Math.floor(items.length / 2)]].slice(0, samplesPerKind)) {
          const json = item && samples.length < maxSamples ? sampleObject(item.toPlainObject()) : undefined;

          if (json && !samples.some((sample) => sample.json === json)) {
            samples.push({ kind: item.kind, json });
          }
        }
      }

      return {
        kinds: lists
          .map((list) => ({ kind: stores[list].api.kind, count: stores[list].items.length }))
          .filter(({ count }) => count > 0),
        checks: checks.checks.get().map((check) => ({ id: check.id, title: check.title })),
        themes: (await runner.groupFindings()).slice(0, themesShown),
        samples,
      };
    };

    const test = async (proposal: CheckProposal): Promise<CheckProposal> => {
      try {
        const report = await testCheck(proposal.yaml);

        return {
          ...proposal,
          test: {
            problems: report.problems,
            findings: report.findings.length,
            objects: [...report.objectCounts.values()].reduce((sum, count) => sum + count, 0),
          },
        };
      } catch (error) {
        return { ...proposal, test: { problems: [String(error)], findings: 0, objects: 0 } };
      }
    };

    return {
      status,
      suggestions,
      run: async () => {
        if (status.get().running) {
          return;
        }

        const settings = (state.aiChat ?? defaultAiChatPreferences).checkModel;
        const set = (next: { running: boolean; message?: string }) => runInAction(() => status.set(next));

        set({ running: true, message: "Reading a summary of the cluster" });

        try {
          const clusterName = cluster?.name.get() ?? "";
          const systemPrompt = suggestChecksSystemPrompt(checkAuthoringGuide);
          const prompt = buildSweepPrompt(clusterName, await sweep());

          set({ running: true, message: "Asking the model for checks" });

          const result = await requestFromChannel(aiBackgroundRunChannel, {
            feature: "suggest-checks",
            clusterId: di.inject(hostedClusterIdInjectable) ?? "",
            clusterName,
            provider: settings.provider,
            model: settings.model,
            effort: settings.effort,
            systemPrompt,
            prompt,
            tools: [],
            estimate: { input: estimateTokens(systemPrompt) + estimateTokens(prompt), output: outputTokens },
          });

          if (!result.ok) {
            set({
              running: false,
              message: result.reason === "budget" ? `Skipped by the spending limit: ${result.message}` : result.message,
            });

            return;
          }

          const proposals = parseProposals(result.text);

          set({ running: true, message: `Testing ${proposals.length} proposed checks against the cluster` });

          const tested: CheckProposal[] = [];

          for (const proposal of proposals) {
            tested.push(await test(proposal));
          }

          save({
            at: Date.now(),
            provider: settings.provider,
            model: result.entry?.model || settings.model,
            proposals: tested,
          });
          set({ running: false, message: proposals.length ? undefined : "The model proposed no valid check." });
        } catch (error) {
          set({ running: false, message: String(error instanceof Error ? error.message : error) });
        }
      },
      dismiss: (name) => {
        const current = suggestions.get();

        if (current) {
          save({ ...current, proposals: current.proposals.filter((proposal) => proposal.name !== name) });
        }
      },
    };
  },
});

export default checkSuggesterInjectable;
