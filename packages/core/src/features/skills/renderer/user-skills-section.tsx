/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { Switch } from "../../../renderer/components/switch";
import { maxUserSkillFolders, shortPath } from "../common/user-skills";
import styles from "./skills-panel.module.scss";

import type { OpenPathPickingDialog } from "../../path-picking-dialog/renderer/pick-paths.injectable";
import type { SkillsAction } from "../common/channels";
import type { UserSkillFolderOverview, UserSkillSummary, UserSkillsOverview } from "../common/user-skills";

export interface UserSkillsSectionProps {
  readonly overview: UserSkillsOverview;
  /** The names of Freelens's skills here, which replace a skill of the user of the same name. */
  readonly freelensSkills: ReadonlySet<string>;
  readonly act: (action: SkillsAction) => unknown;
  readonly pickPaths: OpenPathPickingDialog;
}

const SkillLine = ({ skill, replaced }: { skill: UserSkillSummary; replaced: boolean }) => (
  <div className={styles.skill} data-testid={`user-skill-${skill.name}`}>
    <div className={styles.row} title={skill.path}>
      <strong>{skill.name}</strong>
      {skill.scripts && (
        <span
          className={styles.badge}
          title="It has scripts or shell commands, which the chat cannot run: the agent uses Freelens's tools instead"
        >
          scripts not run
        </span>
      )}
      {replaced && (
        <span className={styles.badge} title="A Freelens skill of the same name is used instead">
          replaced
        </span>
      )}
      <span className={styles.description}>{skill.description}</span>
    </div>
    {skill.problems.length > 0 && (
      <div className={styles.problem}>
        <Icon small material="error" /> Not used: {skill.problems.join(" ")}
      </div>
    )}
  </div>
);

const FolderBlock = ({
  folder,
  home,
  enabled,
  freelensSkills,
  onRemove,
}: {
  folder: UserSkillFolderOverview;
  home: string;
  enabled: boolean;
  freelensSkills: ReadonlySet<string>;
  onRemove: () => void;
}) => (
  <div className={styles.userFolder} data-testid="user-skills-folder">
    <div className={styles.row}>
      <Icon small material="folder" />
      <code title={folder.path}>{shortPath(folder.path, home)}</code>
      {!folder.exists && <span className={styles.muted}>not found</span>}
      {enabled && folder.exists && (
        <span className={styles.muted}>
          {folder.skills.length + folder.more} skill{folder.skills.length + folder.more === 1 ? "" : "s"}
          {folder.more > 0 ? `, ${folder.more} more not read` : ""}
        </span>
      )}
      <span className={styles.spacer} />
      <Button plain label="Remove" onClick={onRemove} />
    </div>
    {enabled &&
      folder.skills.map((skill) => (
        <SkillLine key={skill.path} skill={skill} replaced={freelensSkills.has(skill.name)} />
      ))}
  </div>
);

/**
 * "Use my skills": the skills of the user's own skill folders (Claude Code's, Codex's), offered to
 * the chats read-only. Nothing in the folders is read while it is off.
 */
export const UserSkillsSection = ({ overview, freelensSkills, act, pickPaths }: UserSkillsSectionProps) => {
  const paths = overview.folders.map((folder) => folder.path);
  const setFolders = (folders: readonly string[]) => act({ type: "user-skills", folders });
  const full = paths.length >= maxUserSkillFolders;

  return (
    <section className={styles.scope} data-testid="skills-user">
      <div className={styles.scopeHeader}>
        <h3>Yours</h3>
        <Switch
          checked={overview.enabled}
          onChange={(enabled) => act({ type: "user-skills", enabled })}
          data-testid="user-skills-switch"
        >
          Use my skills
        </Switch>
        <span className={styles.muted}>read-only; scripts never run</span>
      </div>
      {overview.folders.map((folder) => (
        <FolderBlock
          key={folder.path}
          folder={folder}
          home={overview.home}
          enabled={overview.enabled}
          freelensSkills={freelensSkills}
          onRemove={() => setFolders(paths.filter((path) => path !== folder.path))}
        />
      ))}
      {overview.folders.length === 0 && <div className={styles.muted}>No folders.</div>}
      <div className={styles.row}>
        <Button
          outlined
          label="Add folder…"
          disabled={full}
          data-testid="user-skills-add"
          onClick={() =>
            pickPaths({
              message: "A folder of skills, each a folder with a SKILL.md",
              buttonLabel: "Add",
              properties: ["openDirectory"],
              onPick: ([path]) => {
                if (path && !paths.includes(path)) setFolders([...paths, path]);
              },
            })
          }
        />
        {overview.suggestions.map((path) => (
          <Button
            key={path}
            plain
            label={`+ ${shortPath(path, overview.home)}`}
            disabled={full}
            data-testid="user-skills-suggestion"
            onClick={() => setFolders([...paths, path])}
          />
        ))}
      </div>
    </section>
  );
};
