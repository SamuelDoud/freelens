/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import skill from "../../../../../../plugins/freelens/skills/write-freelens-check/SKILL.md?raw";

/**
 * How to write a check, for the AI chat: the write-freelens-check skill of the freelens plugin,
 * without its front matter, so that the chat and the coding agents read the same text.
 */
export const checkAuthoringGuide: string = skill.replace(/^---\n[\s\S]*?\n---\n+/, "");
