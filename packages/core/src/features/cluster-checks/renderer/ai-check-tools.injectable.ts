/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { runInAction, when } from "mobx";
import { findingMessageForModel } from "../../ai-chat/common/cluster-data";
import { checkAuthoringGuide } from "../common/check-guide";
import { describeCheckTest } from "../common/describe-check-test";
import navigateToChecksInjectable from "../common/navigate-to-checks.injectable";
import checkDraftInjectable from "./check-draft.injectable";
import clusterCheckFindingsInjectable from "./findings.injectable";
import testCheckInjectable from "./test-check.injectable";

import type { AiCheckTools } from "../../ai-chat/renderer/tool-executor";

const findingsShown = 100;

/** The checks as the AI chat's tools use them. Nothing here changes the cluster. */
const aiCheckToolsInjectable = getInjectable({
  id: "ai-check-tools",
  instantiate: (di): AiCheckTools => {
    const checks = di.inject(clusterCheckFindingsInjectable);
    const testCheck = di.inject(testCheckInjectable);
    const draft = di.inject(checkDraftInjectable);
    const navigateToChecks = di.inject(navigateToChecksInjectable);

    return {
      findings: async ({ severity, namespace, check }) => {
        // Runs the checks for the question when they do not run already, and lets them go after a while.
        const stop = checks.run("background");

        try {
          await when(() => checks.isLoaded.get(), { timeout: 30_000 }).catch(() => {});

          const found = checks.findings
            .get()
            .filter(
              (finding) =>
                (!severity || finding.severity === severity) &&
                (!namespace || finding.namespace === namespace) &&
                (!check || finding.checkId === check),
            );

          if (found.length === 0) {
            return "The checks find nothing that matches.";
          }

          const byCheck = new Map<string, typeof found>();

          for (const finding of found.slice(0, findingsShown)) {
            const group = byCheck.get(finding.checkId);

            if (group) group.push(finding);
            else byCheck.set(finding.checkId, [finding]);
          }

          const sections = [...byCheck].map(([checkId, findings]) => {
            const definition = checks.checkById.get().get(checkId);

            return [
              `${definition?.title ?? checkId} (check ${checkId}, ${findings[0].severity}). ${definition?.remedy ?? ""}`,
              ...findings.map(
                (finding) =>
                  `- ${finding.kind} ${finding.namespace ? `${finding.namespace}/` : ""}${finding.name}: ${findingMessageForModel(finding.kind, finding.message)}`,
              ),
            ].join("\n");
          });

          return [
            `${found.length} findings${found.length > findingsShown ? `, the first ${findingsShown}` : ""}:`,
            ...sections,
          ].join("\n\n");
        } finally {
          setTimeout(stop, 60_000);
        }
      },
      guide: () => checkAuthoringGuide,
      test: async (yaml) => describeCheckTest(await testCheck(yaml)),
      propose: async (yaml) => {
        const report = await testCheck(yaml);

        if (report.problems.length) {
          return `Not proposed. ${describeCheckTest(report)}`;
        }

        runInAction(() => draft.set({ text: yaml, origin: "ai" }));
        navigateToChecks();

        return `Proposed: the check is in the editor of the Checks page, which is open now, with its findings. The user reviews it and decides whether to save it or to share it in the cluster.\n\n${describeCheckTest(report)}`;
      },
    };
  },
});

export default aiCheckToolsInjectable;
