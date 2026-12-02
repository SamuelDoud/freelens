/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { Finding } from "../common/finding";

export type ExplainFinding = (finding: Finding) => Promise<void>;

/** The first message of a chat about one finding: what was found, and what the user wants. */
export const explainFindingMessage = (finding: Finding, title: string, remedy: string): string =>
  [
    `The Freelens check "${title}" found a problem with ${finding.kind} ${finding.namespace ? `${finding.namespace}/` : ""}${finding.name}: ${finding.message}`,
    `The check says: ${remedy}`,
    "Look at the object, its events and, for a workload, its pods and their logs. Explain what is wrong and why, and how to fix it here. Do not change anything.",
  ].join("\n\n");

/** Opens an AI chat that starts by explaining one finding. */
const explainFindingInjectable = getInjectable({
  id: "explain-cluster-check-finding",
  instantiate: (di): ExplainFinding => {
    const openAiChat = di.inject(openAiChatInjectable);
    const checks = di.inject(clusterCheckFindingsInjectable);

    return (finding) => {
      const check = checks.checkById.get().get(finding.checkId);

      return openAiChat(
        undefined,
        explainFindingMessage(finding, check?.title ?? finding.checkId, check?.remedy ?? ""),
      );
    };
  },
});

export default explainFindingInjectable;
