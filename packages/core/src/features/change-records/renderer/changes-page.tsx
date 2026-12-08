/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { showErrorNotificationInjectable, showShortInfoNotificationInjectable } from "@freelensapp/notifications";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useMemo, useState } from "react";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { Input } from "../../../renderer/components/input";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import { NamespacesFilter } from "../../../renderer/components/namespaces/namespaces-filter";
import { Select } from "../../../renderer/components/select";
import { Switch } from "../../../renderer/components/switch";
import { byNewestFirst, describeTarget, describeVia, matchesChangeRecordFilter } from "../common/change-record";
import { exportChangeRecordsChannel, verifyChangeRecordsChannel } from "../common/channels";
import { describeDryRun, describeLockScope } from "../common/describe";
import { isOwnLock } from "../common/locks";
import changeIdentityInjectable from "./change-identity.injectable";
import changePipelineInjectable from "./change-pipeline.injectable";
import { DiffView } from "./change-preview";
import styles from "./change-records.module.scss";
import changeSettingsInjectable from "./change-settings.injectable";
import confirmChangeInjectable from "./confirm-change.injectable";
import { installBundleText, installChange } from "./install-bundle";
import localChangeLogInjectable from "./local-change-log.injectable";
import { OwnLockActions } from "./lock-banner";
import lockStoreInjectable from "./lock-store.injectable";

import type { RequestChannel } from "@freelensapp/messaging";

import type { ChangeOutcomeKind, ChangeRecord, ChangeRecordFilter } from "../common/change-record";
import type { ChangeExportFormat } from "../common/export";
import type { ChainReport } from "../common/log-chain";
import type { ChangeIdentity } from "./change-identity.injectable";
import type { ChangePipeline } from "./change-pipeline";
import type { ChangeSettings } from "./change-settings.injectable";
import type { ConfirmChangeWith } from "./confirm-change.injectable";
import type { LocalChangeLog } from "./local-change-log.injectable";
import type { LockStore } from "./lock-store.injectable";

interface Dependencies {
  readonly localLog: LocalChangeLog;
  readonly settings: ChangeSettings;
  readonly lockStore: LockStore;
  readonly identity: ChangeIdentity;
  readonly pipeline: ChangePipeline;
  readonly confirmChange: ConfirmChangeWith;
  readonly clusterId: string;
  readonly clusterName: string;
  readonly requestFromChannel: <Request, Response>(
    channel: RequestChannel<Request, Response>,
    request: Request,
  ) => Promise<Response>;
  readonly showError: (message: string) => void;
  readonly showInfo: (message: string) => void;
}

const time = (iso: string) =>
  Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "medium" })
    : iso;

const anyValue = "";

const options = (values: readonly string[], all: string) => [
  { value: anyValue, label: all },
  ...values.map((value) => ({ value, label: value })),
];

const RecordDetail = ({ record }: { record: ChangeRecord }) => (
  <div className={styles.detail} data-testid="change-record-detail">
    <dl className={styles.facts}>
      <dt>Record</dt>
      <dd>{record.id}</dd>
      <dt>By</dt>
      <dd>
        {record.actor.username}
        {record.actor.source === "kubeconfig" ? " (from the kubeconfig: the API server did not say)" : ""}
      </dd>
      <dt>Via</dt>
      <dd>{record.via.kind === "agent" ? `AI agent: ${describeVia(record.via)}` : "Freelens UI"}</dd>
      {record.via.kind === "agent" && (
        <>
          <dt>Agent</dt>
          <dd data-testid="change-agent">{record.via.agent ?? record.via.provider ?? "unknown"}</dd>
          <dt>Model</dt>
          <dd data-testid="change-model">{record.via.model || "not named"}</dd>
          {record.via.chatId && (
            <>
              <dt>Chat</dt>
              <dd data-testid="change-chat">{record.via.chatId}</dd>
            </>
          )}
          {record.via.tool && (
            <>
              <dt>Tool</dt>
              <dd>{record.via.tool}</dd>
            </>
          )}
        </>
      )}
      {record.approvedBy && (
        <>
          <dt>Approved</dt>
          <dd>
            {`by ${record.approvedBy}${record.approvedAt ? ` at ${time(record.approvedAt)}` : ""}${
              record.approval === "allowed-in-chat" ? " (Allow changes, without asking for each)" : ""
            }`}
          </dd>
        </>
      )}
      <dt>Target</dt>
      <dd>
        {`${record.target.apiVersion} ${describeTarget(record.target)}${record.target.uid ? ` (${record.target.uid})` : ""}`}
      </dd>
      <dt>Dry run</dt>
      <dd>{describeDryRun(record.dryRun)}</dd>
      <dt>Outcome</dt>
      <dd>
        {record.outcome.result}
        {record.outcome.message ? `: ${record.outcome.message}` : ""}
        {record.outcome.resourceVersion ? ` (resourceVersion ${record.outcome.resourceVersion})` : ""}
      </dd>
      <dt>Time</dt>
      <dd>{`${time(record.startedAt)} → ${time(record.finishedAt)}`}</dd>
    </dl>
    {record.diff && <DiffView diff={record.diff} />}
  </div>
);

const ChainStatus = ({ report }: { report: ChainReport | undefined }) => {
  if (!report) {
    return null;
  }

  if (report.intact) {
    return (
      <p className={styles.muted} data-testid="change-chain-intact">
        <Icon small material="verified" />
        {` The log on this computer is intact: ${report.chained} record${report.chained === 1 ? "" : "s"} chained${
          report.unchained ? `, ${report.unchained} older without a chain` : ""
        }${
          report.incomplete
            ? `; ${report.incomplete} line${report.incomplete === 1 ? "" : "s"} cut by a crash or a full disk ${
                report.incomplete === 1 ? "is" : "are"
              } not a record`
            : ""
        }.`}
      </p>
    );
  }

  return (
    <div className={styles.chainBroken} data-testid="change-chain-broken">
      <Icon small material="gpp_bad" />
      <span>
        {`The log on this computer was changed after it was written. The chain breaks at ${report.breaks
          .slice(0, 3)
          .map(
            (broken) =>
              `${broken.id} (line ${broken.line}${broken.startedAt ? `, ${time(broken.startedAt)}` : ""}): ${broken.reason}`,
          )
          .join("; ")}${report.breaks.length > 3 ? `, and ${report.breaks.length - 3} more` : ""}.`}
      </span>
    </div>
  );
};

/** Whether this computer's records or the cluster's say more. */
type Source = "local" | "cluster";

const ChangesTable = observer(
  ({ records, sources }: { records: readonly ChangeRecord[]; sources: ReadonlyMap<string, Source> }) => {
    const [open, setOpen] = useState<string>();

    if (records.length === 0) {
      return <p className={styles.muted}>No changes match.</p>;
    }

    return (
      <div className={styles.table} data-testid="change-records">
        <div className={cssNames(styles.row, styles.header)}>
          <span>Time</span>
          <span>By</span>
          <span>Change</span>
          <span>Dry run</span>
          <span>Outcome</span>
        </div>
        {records.map((record) => (
          <div key={record.id}>
            <div
              className={styles.row}
              onClick={() => setOpen(open === record.id ? undefined : record.id)}
              data-testid="change-record-row"
            >
              <span className={styles.cell}>{time(record.startedAt)}</span>
              <span className={styles.cell} title={record.actor.username}>
                {record.via.kind === "agent" && <Icon small material="smart_toy" />} {record.actor.username}
              </span>
              <span className={styles.cell} title={record.summary}>
                {record.summary}
                {sources.get(record.id) === "cluster" && <span className={styles.muted}> (in the cluster)</span>}
              </span>
              <span className={styles.cell}>{record.dryRun.result}</span>
              <span className={cssNames(styles.cell, styles[`outcome-${record.outcome.result}`])}>
                {record.outcome.result}
              </span>
            </div>
            {open === record.id && <RecordDetail record={record} />}
          </div>
        ))}
      </div>
    );
  },
);

const LocksList = observer(({ lockStore, identity }: Pick<Dependencies, "lockStore" | "identity">) => {
  const [me, setMe] = useState<{ user: string; host: string }>();
  const locks = lockStore.live();

  useEffect(() => {
    void Promise.all([identity.actor(), identity.host()]).then(([actor, host]) =>
      setMe({ user: actor.username, host }),
    );
    void lockStore.refresh();
  }, []);

  if (lockStore.unavailable()) {
    return <p className={styles.muted}>The locks cannot be read: {lockStore.unavailable()}</p>;
  }

  if (locks.length === 0) {
    return (
      <p className={styles.muted}>
        Nothing is locked. Lock an object, a workload or a namespace from its menu or its details.
      </p>
    );
  }

  return (
    <div className={styles.table} data-testid="change-locks">
      {locks.map((lock) => {
        const own = me !== undefined && isOwnLock(lock, me);

        return (
          <div key={`${lock.leaseNamespace}/${lock.leaseName}`} className={styles.lockBanner}>
            <Icon small material={lock.automatic ? "hourglass_top" : "lock"} />
            <span>
              <b>{describeLockScope(lock)}</b>
              {` — ${own ? "you" : lock.holderIdentity}${lock.reason ? `: ${lock.reason}` : ""}, until ${new Date(
                lock.expiresAt,
              ).toLocaleTimeString()} (lease ${lock.leaseNamespace}/${lock.leaseName})`}
            </span>
            {own && !lock.automatic && (
              <OwnLockActions lock={lock} lockStore={() => lockStore} identity={() => identity} />
            )}
          </div>
        );
      })}
    </div>
  );
});

const InCluster = observer(
  ({
    settings,
    pipeline,
    confirmChange,
    showError,
  }: Pick<Dependencies, "settings" | "pipeline" | "confirmChange" | "showError">) => {
    const installed = settings.installed();
    const local = settings.local();

    const install = async () => {
      const result = await pipeline.run(
        installChange(),
        confirmChange({
          message: (
            <div>
              <p>
                Freelens applies this with your credentials, which needs cluster-admin. Anyone with the built-in view
                role can then read the records, and anyone with the edit role can write them.
              </p>
              <pre className={cssNames(styles.diff, styles.yaml)} data-testid="install-bundle-yaml">
                {installBundleText}
              </pre>
            </div>
          ),
          labelOk: "Install",
        }),
      );

      if (result.outcome.result === "failed") {
        showError(
          /forbidden/i.test(result.outcome.message ?? "")
            ? `Installing needs cluster-admin: ${result.outcome.message}. A cluster admin can apply the same YAML with kubectl.`
            : `Could not install the change records: ${result.outcome.message}`,
        );
      }

      await settings.refresh();
    };

    return (
      <div className={styles.section} data-testid="changes-in-cluster">
        <span className={styles.sectionTitle}>In the cluster</span>
        {installed === undefined && <span className={styles.muted}>Asking the cluster…</span>}
        {installed === false && (
          <div className={styles.toolbar}>
            <span>
              Every change already shows as an Event on the object it changed. Installing the ChangeRecord kind keeps a
              record of each change in the cluster too, where your team can read it.
            </span>
            <Button
              primary
              label="Install change records in this cluster"
              onClick={() => void install()}
              data-testid="install-change-records"
            />
          </div>
        )}
        {installed === true && (
          <>
            <Switch
              checked={local.recordInCluster !== false}
              onChange={(recordInCluster) => settings.update({ recordInCluster })}
              data-testid="record-in-cluster"
            >
              Record changes in the cluster, as ChangeRecords next to the objects they changed
            </Switch>
            <span className={styles.muted}>
              {`Records are kept ${settings.shared().retentionDays} days. Those of cluster-scoped objects, and their locks, go in the namespace "${settings.clusterScopedNamespace()}".`}
            </span>
          </>
        )}
      </div>
    );
  },
);

const NonInjectedChangesPage = observer((dependencies: Dependencies) => {
  const { localLog, settings, lockStore, identity, clusterId, clusterName, requestFromChannel } = dependencies;
  const [tab, setTab] = useState<"changes" | "locks">("changes");
  const [filter, setFilter] = useState<ChangeRecordFilter>({});
  const [clusterRecords, setClusterRecords] = useState<ChangeRecord[]>([]);
  const [chain, setChain] = useState<ChainReport>();
  const installed = settings.installed();
  const local = localLog.records();

  const loadClusterRecords = () => {
    if (settings.installed()) {
      settings.records.list().then(setClusterRecords, () => setClusterRecords([]));
    }
  };

  useEffect(() => {
    void localLog.reload().catch(() => {});
  }, []);
  useEffect(loadClusterRecords, [installed, local.length]);
  const verifyChain = (fresh = false) =>
    requestFromChannel(verifyChangeRecordsChannel, { clusterId, fresh }).then(setChain, () => setChain(undefined));

  useEffect(() => void verifyChain(), [local.length]);

  const { records, sources } = useMemo(() => {
    const merged = new Map<string, ChangeRecord>();
    const sourceOf = new Map<string, Source>();

    for (const record of clusterRecords) {
      merged.set(record.id, record);
      sourceOf.set(record.id, "cluster");
    }

    for (const record of local) {
      merged.set(record.id, record);
      sourceOf.set(record.id, "local");
    }

    return { records: [...merged.values()].sort(byNewestFirst), sources: sourceOf };
  }, [local, clusterRecords]);

  const shown = records.filter((record) => matchesChangeRecordFilter(record, filter));
  const kinds = [...new Set(records.map((record) => record.target.kind))].sort();
  const namespaces = [
    ...new Set(
      records.map((record) => record.target.namespace).filter((namespace): namespace is string => !!namespace),
    ),
  ].sort();

  const exportAs = async (format: ChangeExportFormat) => {
    try {
      const { file, count } = await requestFromChannel(exportChangeRecordsChannel, {
        clusterId,
        clusterName,
        format,
        filter,
      });

      if (file) {
        dependencies.showInfo(`Exported ${count} change${count === 1 ? "" : "s"} to ${file}`);
      }
    } catch (error) {
      dependencies.showError(`Could not export the changes: ${String(error)}`);
    }
  };

  return (
    <TabLayout scrollable>
      <div className={styles.page} data-testid="changes-page">
        <div className={styles.toolbar}>
          <Button
            primary={tab === "changes"}
            plain={tab !== "changes"}
            label={`Changes (${records.length})`}
            onClick={() => setTab("changes")}
            data-testid="changes-tab"
          />
          <Button
            primary={tab === "locks"}
            plain={tab !== "locks"}
            label={`Locks (${lockStore.live().length})`}
            onClick={() => setTab("locks")}
            data-testid="locks-tab"
          />
          <span className={styles.spacer} />
          <Button plain label="Export JSON lines" onClick={() => void exportAs("jsonl")} />
          <Button plain label="Export OpenTelemetry" onClick={() => void exportAs("otlp")} />
        </div>
        {tab === "changes" ? (
          <>
            <div className={styles.toolbar}>
              <Select
                id="changes-via"
                options={options(["user", "agent"], "By anyone")}
                value={filter.via ?? anyValue}
                onChange={(option) =>
                  setFilter({ ...filter, via: (option?.value || undefined) as ChangeRecordFilter["via"] })
                }
              />
              <Select
                id="changes-kind"
                options={options(kinds, "Any kind")}
                value={filter.kind ?? anyValue}
                onChange={(option) => setFilter({ ...filter, kind: option?.value || undefined })}
              />
              <NamespacesFilter
                id="changes-namespace"
                testId="changes-namespace"
                names={namespaces}
                selected={filter.namespaces ?? []}
                onChange={(selected) => setFilter({ ...filter, namespaces: selected.length ? selected : undefined })}
              />
              <Select
                id="changes-outcome"
                options={options(["succeeded", "failed", "conflict", "cancelled"], "Any outcome")}
                value={filter.outcome ?? anyValue}
                onChange={(option) =>
                  setFilter({ ...filter, outcome: (option?.value || undefined) as ChangeOutcomeKind | undefined })
                }
              />
              <Input
                value={filter.text ?? ""}
                placeholder="Search"
                onChange={(text) => setFilter({ ...filter, text })}
              />
              <Button
                plain
                label="Reload"
                onClick={() => void Promise.all([localLog.reload().then(loadClusterRecords), verifyChain(true)])}
              />
            </div>
            <ChainStatus report={chain} />
            <ChangesTable records={shown} sources={sources} />
            <p className={styles.muted}>
              Freelens records what it changes: from its views, its editor and its AI chat. Commands typed in its
              terminal, and anything done with other tools, are not recorded here.
            </p>
            <InCluster {...dependencies} />
          </>
        ) : (
          <LocksList lockStore={lockStore} identity={identity} />
        )}
      </div>
    </TabLayout>
  );
});

export const ChangesPage = withInjectables<Dependencies>(NonInjectedChangesPage, {
  getProps: (di) => {
    const cluster = di.inject(hostedClusterInjectable);

    return {
      localLog: di.inject(localChangeLogInjectable),
      settings: di.inject(changeSettingsInjectable),
      lockStore: di.inject(lockStoreInjectable),
      identity: di.inject(changeIdentityInjectable),
      pipeline: di.inject(changePipelineInjectable),
      confirmChange: di.inject(confirmChangeInjectable),
      clusterId: cluster?.id ?? "",
      clusterName: cluster?.name.get() ?? "cluster",
      requestFromChannel: di.inject(requestFromChannelInjectionToken),
      showError: di.inject(showErrorNotificationInjectable),
      showInfo: di.inject(showShortInfoNotificationInjectable),
    };
  },
});
