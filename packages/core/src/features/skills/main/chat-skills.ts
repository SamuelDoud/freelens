/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { scopeLabel, scopeOfKind } from "../common/scopes";
import { isValidSkillName } from "../common/skill-document";

import type { AiToolResult } from "../../ai-chat/common/channels";
import type { AiChatSkills, AiSkillsChat } from "../../ai-chat/main/chat-host";
import type { SkillContext } from "../common/scopes";
import type { SkillsService } from "./skills-service";

const contextOf = (chat: AiSkillsChat): SkillContext => ({
  cluster: { id: chat.clusterId, name: chat.clusterName },
  ...(chat.multiview ? { multiview: { id: chat.multiview.id, name: chat.multiview.name } } : {}),
});

const text = (args: Record<string, unknown>, key: string) =>
  typeof args[key] === "string" && args[key] !== "" ? (args[key] as string) : undefined;

const editsOf = (value: unknown) =>
  Array.isArray(value)
    ? value.flatMap((edit) =>
        typeof edit === "object" && edit !== null && typeof edit.old === "string" && typeof edit.new === "string"
          ? [{ old: edit.old as string, new: edit.new as string }]
          : [],
      )
    : undefined;

/** The skill tools of the chats, which run in the main process where the skills folder is. */
export const chatSkills = (service: SkillsService): AiChatSkills => ({
  handles: (name) => name === "read_skill" || name === "propose_skill_edit",

  instructions: async (chat) => {
    const context = contextOf(chat);
    const skills = await service.catalog(context);

    return {
      text: await service.instructions(context),
      skills: skills.filter((skill) => skill.origin !== "builtin").map((skill) => skill.name),
    };
  },

  call: async (chat, name, rawArgs): Promise<AiToolResult> => {
    const args = (typeof rawArgs === "object" && rawArgs !== null ? rawArgs : {}) as Record<string, unknown>;
    const context = contextOf(chat);

    try {
      if (name === "read_skill") {
        const skill = text(args, "name");

        if (!skill) return { ok: false, text: '"name" is required.' };

        return { ok: true, text: await service.read(context, skill, text(args, "file")) };
      }

      const scope = scopeOfKind(context, text(args, "scope") ?? "");
      const skill = text(args, "skill") ?? "";
      const reason = text(args, "reason") ?? "";

      if (!scope) {
        return {
          ok: false,
          text: `"scope" must be global, cluster${context.multiview ? " or multiview" : " (this chat is not in a multiview)"}.`,
        };
      }

      if (!isValidSkillName(skill)) {
        return { ok: false, text: '"skill" must be a skill name: lowercase letters, digits and single hyphens.' };
      }

      if (!reason) {
        return { ok: false, text: '"reason" is required: say in a line why the skill should change.' };
      }

      const result = await service.propose(
        scope,
        skill,
        { content: text(args, "content"), edits: editsOf(args.edits), description: text(args, "description"), reason },
        {
          author: chat.background
            ? `scheduled refresh by ${chat.agent} on ${chat.clusterName}`
            : `${chat.agent} in a chat on ${chat.clusterName}`,
          clusterIds: scope.kind === "multiview" ? (chat.multiview?.clusterIds ?? []) : [chat.clusterId],
        },
      );

      if (result.kind === "error") {
        return { ok: false, text: result.text };
      }

      if (result.kind === "saved") {
        return {
          ok: true,
          text: "Saved without asking: this scope lets agents update generated sections. The user can undo it in Skills.",
        };
      }

      if (chat.background) {
        return { ok: true, text: "Proposed. The change waits for the user on the Skills page." };
      }

      const { proposal } = result;
      const settled = service.decision(proposal.id);
      const approved = await chat.approve(
        `${proposal.before === undefined ? "New skill" : "Skill edit"} ${scopeLabel(scope)} › ${skill}: ${reason}`,
        {
          dryRun: { result: "skipped" },
          dryRunText: proposal.generatedOnly
            ? "Changes only generated sections. Every saved version can be undone in Skills."
            : "Every saved version can be undone in Skills.",
          diff: proposal.diff,
        },
        settled,
      );

      // Settled in the chat: tell the service, which saves it. Settled on the Skills page, or replaced
      // by a later proposal, it was settled already and its decision says whether it was saved.
      const saved = (await service.decide(proposal.id, approved)) ?? (await settled);

      return saved
        ? { ok: true, text: `The user approved the change; the skill ${skill} is saved.` }
        : {
            ok: true,
            text: `${approved ? "The change was not saved: it was replaced or withdrawn." : "The user rejected the change; nothing was saved."}`,
          };
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  },
});
