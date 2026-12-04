/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { showErrorNotificationInjectable } from "@freelensapp/notifications";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import { Select } from "../../../renderer/components/select";
import openPathPickingDialogInjectable from "../../path-picking-dialog/renderer/pick-paths.injectable";
import { skillRefreshIntervals, skillsActionChannel, skillsOverviewChannel } from "../common/channels";
import { SkillsPanel } from "./skills-panel";
import styles from "./skills-panel.module.scss";
import skillsRevisionInjectable from "./skills-revision.injectable";

import type { RequestFromChannel } from "@freelensapp/messaging";

import type { IObservableValue } from "mobx";

import type { OpenPathPickingDialog } from "../../path-picking-dialog/renderer/pick-paths.injectable";
import type { SkillsAction, SkillsOverview } from "../common/channels";

interface Dependencies {
  readonly requestFromChannel: RequestFromChannel;
  readonly revision: IObservableValue<number>;
  readonly pickPaths: OpenPathPickingDialog;
  readonly showError: (message: string) => void;
}

/** Preferences → AI → Skills: where the skills live, how often generated ones refresh, and the global ones. */
const NonInjectedSkillsPreferences = observer(
  ({ requestFromChannel, revision, pickPaths, showError }: Dependencies) => {
    const [overview, setOverview] = useState<SkillsOverview>();
    const version = revision.get();

    useEffect(() => {
      void requestFromChannel(skillsOverviewChannel, { only: "global" }).then(setOverview);
    }, [version]);

    const act = async (action: SkillsAction) => {
      const result = await requestFromChannel(skillsActionChannel, action);

      if (!result.ok) showError(result.error);
    };

    return (
      <section id="skills" data-testid="skills-preferences">
        <SubTitle title="Skills" />
        <p className={styles.muted}>
          Guides the agents read when they help: your clusters&apos; layout, conventions, runbooks. Each skill is a
          folder with a SKILL.md (the Agent Skills format) in the skills folder: global/, multiview/&lt;name&gt;/ and
          cluster/&lt;name&gt;/. Keep it in Git if you like; edits there apply at once. A cluster&apos;s and a
          multiview&apos;s skills are on the Skills page of the cluster.
        </p>
        <div className={styles.row}>
          <code data-testid="skills-folder">{overview?.folder ?? "…"}</code>
          <Button
            outlined
            label="Change…"
            onClick={() =>
              pickPaths({
                message: "The folder for your skills",
                buttonLabel: "Use this folder",
                properties: ["openDirectory", "createDirectory"],
                defaultPath: overview?.folder,
                onPick: async ([folder]) => {
                  if (folder) await act({ type: "folder", folder });
                },
              })
            }
          />
          <Button plain label="Open" onClick={() => act({ type: "open-folder" })} />
        </div>
        <div className={styles.row}>
          <span>Refresh generated skills</span>
          <Select
            id="skills-refresh-interval"
            themeName="lens"
            options={skillRefreshIntervals.map(({ value, label }) => ({ value, label }))}
            value={overview?.refreshInterval}
            onChange={(option) => option && act({ type: "refresh-interval", interval: option.value })}
          />
          <span className={styles.muted}>
            while the cluster is connected, or sooner when it changed; changes wait for your review
          </span>
        </div>
        <SkillsPanel context={{ only: "global" }} />
      </section>
    );
  },
);

export const SkillsPreferences = withInjectables<Dependencies>(NonInjectedSkillsPreferences, {
  getProps: (di) => ({
    requestFromChannel: di.inject(requestFromChannelInjectionToken),
    revision: di.inject(skillsRevisionInjectable),
    pickPaths: di.inject(openPathPickingDialogInjectable),
    showError: di.inject(showErrorNotificationInjectable),
  }),
});
