/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { byNewestFirst } from "../common/change-record";
import { appendChangeRecordChannel, listChangeRecordsChannel } from "../common/channels";

import type { ChangeRecord } from "../common/change-record";

export interface LocalChangeLog {
  /** The records of the cluster on this computer, newest first; loaded on first use. */
  readonly records: () => readonly ChangeRecord[];
  readonly loaded: () => boolean;
  readonly append: (record: ChangeRecord) => Promise<void>;
  readonly reload: () => Promise<void>;
}

const localChangeLogInjectable = getInjectable({
  id: "local-change-log",
  instantiate: (di): LocalChangeLog => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const clusterId = di.inject(hostedClusterIdInjectable) ?? "";
    const records = observable.box<readonly ChangeRecord[]>([], { deep: false });
    const loaded = observable.box(false);
    let loading: Promise<void> | undefined;

    const reload = () => {
      loading ??= requestFromChannel(listChangeRecordsChannel, { clusterId })
        .then((read) =>
          runInAction(() => {
            // Records appended while the log was read stay.
            const known = new Set(read.map((record) => record.id));

            records.set([...read, ...records.get().filter((record) => !known.has(record.id))].sort(byNewestFirst));
            loaded.set(true);
          }),
        )
        .finally(() => {
          loading = undefined;
        });

      return loading;
    };

    return {
      records: () => {
        if (!loaded.get() && !loading) {
          void reload().catch(() => {});
        }

        return records.get();
      },
      loaded: () => loaded.get(),
      append: async (record) => {
        runInAction(() =>
          records.set([record, ...records.get().filter((known) => known.id !== record.id)].sort(byNewestFirst)),
        );
        await requestFromChannel(appendChangeRecordChannel, { clusterId, record });
      },
      reload,
    };
  },
});

export default localChangeLogInjectable;
