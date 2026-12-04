/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** The label of a ConfigMap that shares a skill with everyone who opens the cluster in Freelens. */
export const sharedSkillLabel = "freelens.app/skill";
/** The key of the shared ConfigMap that holds the skill. */
export const sharedSkillKey = "SKILL.md";

/** The ConfigMap a skill of this name is shared as. */
export const sharedSkillConfigMapName = (name: string) => `freelens-skill-${name}`.slice(0, 253);
