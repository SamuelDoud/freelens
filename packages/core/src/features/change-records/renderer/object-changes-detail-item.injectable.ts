/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { recordIsAbout } from "../common/change-record";
import changeSettingsInjectable from "./change-settings.injectable";
import localChangeLogInjectable from "./local-change-log.injectable";
import { ObjectChanges } from "./object-changes";

import type { ChangeSettings } from "./change-settings.injectable";
import type { LocalChangeLog } from "./local-change-log.injectable";

/**
 * An object's changes, near the top of its details: when this computer changed it, or when the
 * cluster keeps records and may have some. Outside a cluster frame there are none.
 */
const objectChangesDetailItemInjectable = getInjectable({
  id: "change-records-object-changes-detail-item",
  instantiate: (di) => {
    let sources: { localLog: LocalChangeLog; settings: ChangeSettings } | null | undefined;

    const resolve = () => {
      if (sources === undefined) {
        try {
          sources = { localLog: di.inject(localChangeLogInjectable), settings: di.inject(changeSettingsInjectable) };
        } catch {
          sources = null;
        }
      }

      return sources;
    };

    return {
      Component: ObjectChanges,
      isFor: (object) => {
        const resolved = resolve();

        if (!resolved) {
          return false;
        }

        const about = { kind: object.kind, namespace: object.getNs(), name: object.getName(), uid: object.getId() };

        return (
          resolved.settings.installed() === true ||
          resolved.localLog.records().some((record) => recordIsAbout(record, about))
        );
      },
      // Before the kind's own details, whose lists can be long.
      orderNumber: 5,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default objectChangesDetailItemInjectable;
