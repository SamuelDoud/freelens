/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { wrapClusterData } from "../../ai-chat/common/cluster-data";
import { proposedSkillText, withoutClusterDataWrappers } from "./proposals";
import { generatedSectionEnd, generatedSectionStart } from "./skill-document";

const text = (body: string) => `---\nname: runbook\ndescription: About runbook.\n---\n\n${body}`;
const section = (content: string) => `${generatedSectionStart("namespaces")}\n${content}\n${generatedSectionEnd}\n`;
const marked = (content: string) =>
  section(
    wrapClusterData(
      content,
      "generated section namespaces of the skill runbook, written by an agent",
      "0123456789abcdef",
    ),
  );

describe("withoutClusterDataWrappers", () => {
  it("takes the marker lines out of generated sections, and only there", () => {
    const outside = "BEGIN-CLUSTER-DATA-0123456789abcdef\nmine\nEND-CLUSTER-DATA-0123456789abcdef";

    expect(withoutClusterDataWrappers(`${outside}\n${marked("- 3 namespaces")}`)).toBe(
      `${outside}\n${section("- 3 namespaces")}`,
    );
  });
});

describe("proposedSkillText", () => {
  it("saves the content of a skill copied from read_skill without the markers", () => {
    const current = text(`Mine\n${section("- 3 namespaces")}`);
    const copied = text(`Mine\n${marked("- 3 namespaces")}`.replace("Mine", "Mine, edited"));
    const result = proposedSkillText("runbook", current, { content: copied });

    expect(result).toEqual({ text: text(`Mine, edited\n${section("- 3 namespaces")}`) });
  });
});
