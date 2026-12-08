/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { shell } from "electron";
import { skillsActionChannel } from "../common/channels";
import { isValidSkillName } from "../common/skill-document";
import skillsLibraryInjectable from "./skills-library.injectable";
import skillsServiceInjectable from "./skills-service.injectable";

import type { SkillsAction, SkillsActionResult } from "../common/channels";

const skillsActionListenerInjectable = getRequestChannelListenerInjectable({
  id: "skills-action",
  channel: skillsActionChannel,
  getHandler: (di) => {
    const service = di.inject(skillsServiceInjectable);
    const library = di.inject(skillsLibraryInjectable);

    const run = async (action: SkillsAction): Promise<SkillsActionResult> => {
      switch (action.type) {
        case "read":
          return { ok: true, details: await service.details(action.scope, action.name) };
        case "save":
          await service.save(action.scope, action.name, action.text);
          break;
        case "create":
          if (!isValidSkillName(action.name)) {
            throw new Error("A name is up to 64 lowercase letters, digits and single hyphens, e.g. team-runbook.");
          }

          await service.create(action.scope, action.name, action.description.trim() || `About ${action.name}.`);
          break;
        case "delete":
          await service.remove(action.scope, action.name);
          break;
        case "undo":
          await service.undo(action.scope, action.name);
          break;
        case "restore":
          await service.restore(action.scope, action.name, action.versionId);
          break;
        case "import":
          return { ok: true, ...(await service.importSkill(action.scope, action.path)) };
        case "decide":
          await service.decide(action.proposalId, action.approved);
          break;
        case "auto-update":
          service.setAutoUpdate(action.scope, action.enabled);
          break;
        case "folder":
          if (!isAbsolute(action.folder)) {
            throw new Error("The skills folder must be an absolute path.");
          }

          await mkdir(action.folder, { recursive: true });
          service.setFolder(action.folder);
          break;
        case "refresh-interval":
          service.setRefreshInterval(action.interval);
          break;
        case "user-skills":
          if (action.folders?.some((folder) => !isAbsolute(folder))) {
            throw new Error("A skill folder must be an absolute path.");
          }

          await service.setUserSkills(action);
          break;
        case "open-folder": {
          const scopeDirectory = action.scope ? await library.scopeDirectory(action.scope, true) : library.directory;
          const path =
            scopeDirectory && action.name && isValidSkillName(action.name)
              ? join(scopeDirectory, action.name)
              : scopeDirectory;

          await mkdir(path ?? library.directory, { recursive: true });

          const error = await shell.openPath(path ?? library.directory);

          if (error) throw new Error(error);
          break;
        }
        case "trust":
          service.trust(action.clusterId, action.namespace, action.configMap, action.hash);
          break;
      }

      return { ok: true };
    };

    return (action) =>
      run(action).catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
      }));
  },
});

export default skillsActionListenerInjectable;
