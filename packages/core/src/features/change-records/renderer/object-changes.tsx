/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { DrawerTitle } from "../../../renderer/components/drawer";
import { byNewestFirst, recordIsAbout } from "../common/change-record";
import navigateToChangesInjectable from "../common/navigate-to-changes.injectable";
import styles from "./change-records.module.scss";
import changeSettingsInjectable from "./change-settings.injectable";
import localChangeLogInjectable from "./local-change-log.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ChangeRecord } from "../common/change-record";
import type { ChangeSettings } from "./change-settings.injectable";
import type { LocalChangeLog } from "./local-change-log.injectable";

interface Dependencies {
  readonly localLog: LocalChangeLog;
  readonly settings: ChangeSettings;
  readonly navigateToChanges: () => void;
}

const shownCount = 3;

const aboutOf = (object: KubeObject) => ({
  kind: object.kind,
  namespace: object.getNs(),
  name: object.getName(),
  uid: object.getId(),
});

/** The changes of an object: made here, and, when the cluster keeps records, by anyone. */
const NonInjectedObjectChanges = observer(
  ({ object, localLog, settings, navigateToChanges }: Dependencies & { object: KubeObject }) => {
    const about = aboutOf(object);
    const [inCluster, setInCluster] = useState<ChangeRecord[]>([]);
    const installed = settings.installed();

    useEffect(() => {
      setInCluster([]);

      if (installed) {
        settings.records.list(about).then(setInCluster, () => setInCluster([]));
      }
    }, [about.uid, installed]);

    const byId = new Map<string, ChangeRecord>();

    for (const record of [...inCluster, ...localLog.records().filter((record) => recordIsAbout(record, about))]) {
      byId.set(record.id, record);
    }

    const records = [...byId.values()].sort(byNewestFirst);

    if (records.length === 0) {
      return null;
    }

    return (
      <div data-testid="object-changes">
        <DrawerTitle>Changes</DrawerTitle>
        <div className={styles.objectChanges}>
          {records.slice(0, shownCount).map((record) => (
            <div key={record.id} className={styles.objectChange}>
              {record.via.kind === "agent" && <Icon small material="smart_toy" />}
              <span className={styles.muted}>{new Date(record.startedAt).toLocaleString()}</span>
              <span>{`${record.actor.username}: ${record.summary}`}</span>
              <span className={styles[`outcome-${record.outcome.result}`]}>{record.outcome.result}</span>
            </div>
          ))}
          <Button plain label="All changes" onClick={navigateToChanges} />
        </div>
      </div>
    );
  },
);

export const ObjectChanges = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedObjectChanges, {
  getProps: (di, props) => ({
    ...props,
    localLog: di.inject(localChangeLogInjectable),
    settings: di.inject(changeSettingsInjectable),
    navigateToChanges: () => di.inject(navigateToChangesInjectable)(),
  }),
});
