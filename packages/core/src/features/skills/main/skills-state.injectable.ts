/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { defaultSkillsState } from "./skills-service";

import type { SkillsState } from "./skills-service";

/**
 * What Freelens keeps about skills besides the skills (their folder, trust, baselines, pending
 * proposals), in a file of its data folder rather than in the skills folder, which the user may
 * share through Git.
 */
const skillsStateInjectable = getInjectable({
  id: "skills-state",
  instantiate: (di) => {
    const path = join(di.inject(directoryForUserDataInjectable), "skills-state.json");
    const logger = di.inject(loggerInjectionToken);
    let state: SkillsState | undefined;
    let writing = Promise.resolve();

    return {
      load: (): SkillsState => {
        if (!state) {
          try {
            state = { ...defaultSkillsState, ...(JSON.parse(readFileSync(path, "utf8")) as Partial<SkillsState>) };
          } catch {
            state = defaultSkillsState;
          }
        }

        return state;
      },
      save: (next: SkillsState) => {
        state = next;
        // Written in order, through a temporary file, so that a crash leaves the old state rather than half of one.
        writing = writing
          .then(async () => {
            await mkdir(dirname(path), { recursive: true });
            await writeFile(`${path}.tmp`, JSON.stringify(next), "utf8");
            await rename(`${path}.tmp`, path);
          })
          .catch((error) => logger.warn("[SKILLS]: could not save the state of the skills", error));
      },
    };
  },
});

export default skillsStateInjectable;
