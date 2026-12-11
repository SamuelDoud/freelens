/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { showErrorNotificationInjectable, showShortInfoNotificationInjectable } from "@freelensapp/notifications";
import { Spinner } from "@freelensapp/spinner";
import { cssNames, prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import { formatInterval } from "../../../renderer/components/item-object-list/header";
import kubeSelectedUrlParamInjectable from "../../../renderer/components/kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import { NamespacesFilter } from "../../../renderer/components/namespaces/namespaces-filter";
import { Switch } from "../../../renderer/components/switch";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import { CheckModelStrip, CheckModelView } from "../../check-model/renderer/check-model-view";
import { GpuIdleSettingsField } from "../../gpus/renderer/gpu-idle-settings";
import openTimelineInjectable, {
  findingTime,
  timelineObjectOf,
} from "../../timeline/renderer/open-timeline.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { describeSource } from "../common/custom/custom-check";
import { formatCustomCheck } from "../common/custom/parse-custom-checks";
import { checkSeverities } from "../common/finding";
import { newCheckTemplate } from "../common/new-check-template";
import { defaultClusterChecksPreferences } from "../common/preferences";
import checkDraftInjectable from "./check-draft.injectable";
import { CheckEditor } from "./check-editor";
import checkResultsInjectable from "./check-results.injectable";
import styles from "./cluster-checks.module.scss";
import customChecksInjectable, { maxSharedSources } from "./custom-checks.injectable";
import explainFindingInjectable from "./explain-finding.injectable";
import clusterCheckFindingsInjectable from "./findings.injectable";
import { PreflightView } from "./preflight-view";
import { VulnerabilitiesView } from "./vulnerabilities-view";

import type { IObservableValue } from "mobx";

import type { NamespaceWatchBudget } from "../../../common/k8s-api/namespace-watch-budget";
import type { ToggleKubeDetailsPane } from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import type { PageParam } from "../../../renderer/navigation/page-param";
import type { OpenAiChat } from "../../ai-chat/renderer/open-ai-chat.injectable";
import type { OpenTimeline } from "../../timeline/renderer/open-timeline.injectable";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { CheckSource } from "../common/custom/custom-check";
import type { CheckSeverity, Finding } from "../common/finding";
import type { CheckDraft } from "./check-draft.injectable";
import type { CheckResultsState } from "./check-results.injectable";
import type { CustomChecks } from "./custom-checks.injectable";
import type { ExplainFinding } from "./explain-finding.injectable";
import type { ClusterCheckFindings } from "./findings.injectable";

/** How many findings of one check show before "Show all". */
const shownPerCheck = 25;

export const severityIcon: Record<CheckSeverity, string> = {
  critical: "error",
  warning: "warning_amber",
  info: "info",
};

const severityLabel: Record<CheckSeverity, string> = {
  critical: "Critical",
  warning: "Warning",
  info: "Info",
};

/** The first message of a chat that writes a check from what the user describes. */
export const writeCheckMessage = (description: string) =>
  `Write a Freelens check for this cluster: ${description}\n\nRead get_check_guide first, look at a few real objects of the kinds involved, test the check with test_check until it is valid and evaluates without errors, then call propose_check. Change nothing in the cluster.`;

interface Dependencies {
  readonly checks: ClusterCheckFindings;
  readonly results: CheckResultsState;
  readonly customChecks: CustomChecks;
  readonly draft: IObservableValue<CheckDraft | undefined>;
  readonly preferences: UserPreferencesState;
  readonly selectedUrl: PageParam<string>;
  readonly toggleDetails: ToggleKubeDetailsPane;
  readonly explain: ExplainFinding;
  readonly openAiChat: OpenAiChat;
  readonly openTimeline: OpenTimeline;
  readonly showError: (message: string) => void;
  readonly showInfo: (message: string) => void;
  readonly namespaceWatchBudget: NamespaceWatchBudget | undefined;
}

const sourceTag = (source?: CheckSource) =>
  !source || source.type === "builtin" ? undefined : source.type === "local" ? "Yours" : "Shared";

const errorText = (error: unknown) => String(error instanceof Error ? error.message : error);

const setDisabled = (preferences: UserPreferencesState, checkId: string, disabled: boolean) =>
  runInAction(() => {
    const current = preferences.clusterChecks ?? defaultClusterChecksPreferences;
    const ids = new Set(current.disabled);

    if (disabled) ids.add(checkId);
    else ids.delete(checkId);

    preferences.clusterChecks = { ...current, disabled: [...ids] };
  });

interface CheckGroupProps {
  readonly checkId: string;
  readonly findings: readonly Finding[];
  readonly dependencies: Dependencies;
  /** Findings the user cleared: shown to restore them. */
  readonly cleared?: boolean;
}

const CheckGroup = observer(({ checkId, findings, dependencies, cleared = false }: CheckGroupProps) => {
  const { checks, results, selectedUrl, toggleDetails, explain, draft, preferences, openTimeline } = dependencies;
  const check = checks.checkById.get().get(checkId);
  const [open, setOpen] = useState(check?.severity !== "info");
  const [showAll, setShowAll] = useState(false);

  if (!check) {
    return null;
  }

  const shown = showAll ? findings : findings.slice(0, shownPerCheck);
  // The findings come most severe first: one of them may be less severe than the check, never more.
  const severity = findings[0]?.severity ?? check.severity;
  const tag = sourceTag(check.source);
  const stats = checks.stats.get().get(checkId);
  const spec = check.spec;

  return (
    <section className={styles.group} data-testid={`check-${checkId}`}>
      <div className={styles.groupHeaderRow}>
        <button type="button" className={styles.groupHeader} onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon material={open ? "expand_more" : "chevron_right"} small />
          <Icon material={severityIcon[severity]} className={styles[severity]} small />
          <span className={styles.groupTitle}>{check.title}</span>
          <Icon material="info_outline" small className={styles.remedyIcon} tooltip={check.remedy} />
          <span className={styles.count}>{findings.length}</span>
          {tag && <span className={styles.tag}>{tag}</span>}
          {stats?.stopped ? (
            <span
              className={styles.warning}
              title="The check went over its budget, or is paused or waiting for the next run: its findings are incomplete"
            >
              {stats.stopped}
            </span>
          ) : null}
          {stats?.errorCount ? (
            <span className={styles.warning} title={stats.errors.join("\n")}>
              {`${stats.errorCount} could not be evaluated`}
            </span>
          ) : null}
        </button>
        <span className={styles.groupActions}>
          {cleared ? (
            <Icon material="undo" small tooltip="Restore all" onClick={() => results.restore(findings)} />
          ) : (
            <Icon
              material="clear_all"
              small
              tooltip={`Clear these ${findings.length}: they show again only if they change`}
              onClick={() => results.clear(findings)}
              data-testid="check-group-clear"
            />
          )}
          {spec && (
            <Icon
              material="edit"
              small
              tooltip="Edit"
              onClick={() =>
                runInAction(() => draft.set({ text: formatCustomCheck(spec), source: check.source, origin: "user" }))
              }
            />
          )}
          <Icon
            material="visibility_off"
            small
            tooltip="Turn off"
            onClick={() => setDisabled(preferences, checkId, true)}
          />
        </span>
      </div>
      {open && (
        <>
          {shown.map((finding, index) => (
            <div
              key={`${finding.uid}-${index}`}
              className={cssNames(styles.finding, { [styles.selected]: finding.selfLink === selectedUrl.get() })}
              // Handled here, so that the details drawer does not take it for a click outside it and close.
              onClick={prevDefault(() => finding.selfLink && toggleDetails(finding.selfLink))}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => event.key === "Enter" && finding.selfLink && toggleDetails(finding.selfLink)}
            >
              <span className={styles.object} title={`${finding.kind} ${finding.namespace ?? ""}/${finding.name}`}>
                <span className={styles.objectKind}>{finding.kind} </span>
                {finding.namespace ? `${finding.namespace}/` : ""}
                {finding.name}
              </span>
              <span className={styles.message}>{finding.message}</span>
              <span className={styles.findingActions}>
                <TimelineIcon finding={finding} openTimeline={openTimeline} />
                <Icon
                  material="smart_toy"
                  small
                  tooltip="Explain with AI"
                  onClick={prevDefault(() => void explain(finding))}
                  data-testid="check-finding-explain"
                />
                {cleared ? (
                  <Icon
                    material="undo"
                    small
                    tooltip="Restore"
                    onClick={prevDefault(() => results.restore([finding]))}
                  />
                ) : (
                  <Icon
                    material="done"
                    small
                    tooltip="Clear: it shows again only if it changes"
                    onClick={prevDefault(() => results.clear([finding]))}
                    data-testid="check-finding-clear"
                  />
                )}
              </span>
            </div>
          ))}
          {findings.length > shown.length && (
            <div className={styles.more}>
              <Button plain label={`Show all ${findings.length}`} onClick={() => setShowAll(true)} />
            </div>
          )}
        </>
      )}
    </section>
  );
});

/** Opens the timeline of the finding's object, or of its namespace, ending at the finding's time. */
const TimelineIcon = ({ finding, openTimeline }: { finding: Finding; openTimeline: OpenTimeline }) => {
  const timeline = timelineObjectOf(finding);

  return timeline ? (
    <Icon
      material="history"
      small
      tooltip="What changed before this"
      onClick={prevDefault(() => openTimeline({ ...timeline, at: findingTime(finding, Date.now()) }))}
      data-testid="check-finding-timeline"
    />
  ) : null;
};

const SourceFiles = observer(({ dependencies }: { dependencies: Dependencies }) => {
  const { customChecks, draft, showError, showInfo } = dependencies;
  const files = customChecks.files.get();

  if (files.length === 0) {
    return null;
  }

  const run = async (what: () => Promise<string>) => {
    try {
      showInfo(await what());
    } catch (error) {
      showError(errorText(error));
    }
  };

  return (
    <section className={styles.group} data-testid="check-sources">
      <div className={styles.groupHeaderRow}>
        <span className={cssNames(styles.groupHeader, styles.groupTitle)}>
          Your checks, and the checks shared in this cluster
        </span>
      </div>
      {customChecks.skippedSharedSources.get() > 0 && (
        <div className={styles.sourceRow} data-testid="check-sources-skipped">
          <span className={styles.warning}>
            {`${customChecks.skippedSharedSources.get()} more shared ConfigMaps were not read: at most ${maxSharedSources} are, the oldest first.`}
          </span>
        </div>
      )}
      {files.map(({ source, text, checks, problems }) => {
        const label =
          source.type === "cluster" ? `${source.namespace}/${source.name}` : source.type === "local" ? source.file : "";
        const firstName = checks[0]?.spec?.name ?? "shared-check";

        return (
          <div key={label} className={styles.sourceRow} data-testid={`check-source-${label}`}>
            <span className={styles.object}>
              <span className={styles.tag}>{sourceTag(source)}</span> {label}
            </span>
            <span className={styles.message}>
              {problems.length ? (
                <span className={styles.critical} title={problems.join("\n")}>
                  {`Not valid: ${problems[0].split("\n")[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ""}`}
                </span>
              ) : (
                `${checks.length} ${checks.length === 1 ? "check" : "checks"}. ${describeSource(source)}`
              )}
            </span>
            <span className={styles.groupActions}>
              <Icon
                material="edit"
                small
                tooltip="Edit"
                onClick={() => runInAction(() => draft.set({ text, source, origin: "user" }))}
              />
              <Icon
                material="content_copy"
                small
                tooltip="Copy the YAML, to share it"
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(text);

                    return "Copied the checks as YAML";
                  })
                }
              />
              {source.type === "cluster" && (
                <Icon
                  material="download"
                  small
                  tooltip="Save to my checks"
                  onClick={() =>
                    run(async () => `Saved as ${await customChecks.saveLocal(text, firstName)} in your checks folder`)
                  }
                />
              )}
              {source.type === "cluster" && (
                <Icon
                  material="delete"
                  small
                  tooltip="Stop sharing: delete the ConfigMap"
                  onClick={() =>
                    run(async () => {
                      await customChecks.unshareFromCluster(source.namespace, source.name);

                      return `Deleted the ConfigMap ${source.namespace}/${source.name}`;
                    })
                  }
                />
              )}
              {source.type === "local" && (
                <Icon
                  material="delete"
                  small
                  tooltip="Delete the file"
                  onClick={() =>
                    run(async () => {
                      await customChecks.deleteLocal(source.file);

                      return `Deleted ${source.file}`;
                    })
                  }
                />
              )}
            </span>
          </div>
        );
      })}
    </section>
  );
});

const TurnedOff = observer(({ dependencies }: { dependencies: Dependencies }) => {
  const { checks, preferences } = dependencies;
  const disabled = (preferences.clusterChecks ?? defaultClusterChecksPreferences).disabled;
  const known = disabled.filter((id) => checks.checkById.get().has(id));

  if (known.length === 0) {
    return null;
  }

  return (
    <section className={styles.group} data-testid="checks-turned-off">
      <div className={styles.groupHeaderRow}>
        <span className={cssNames(styles.groupHeader, styles.groupTitle)}>Turned off</span>
      </div>
      {known.map((id) => (
        <div key={id} className={styles.sourceRow}>
          <span className={styles.object}>{checks.checkById.get().get(id)?.title}</span>
          <span className={styles.message}>{id}</span>
          <span className={styles.groupActions}>
            <Icon material="visibility" small tooltip="Turn on" onClick={() => setDisabled(preferences, id, false)} />
          </span>
        </div>
      ))}
    </section>
  );
});

const WriteWithAi = ({ openAiChat, onDone }: { openAiChat: OpenAiChat; onDone: () => void }) => {
  const [description, setDescription] = useState("");
  const send = () => {
    if (description.trim()) {
      void openAiChat(undefined, writeCheckMessage(description.trim()));
      onDone();
    }
  };

  return (
    <div className={styles.aiPrompt} data-testid="check-ai-prompt">
      <Icon material="smart_toy" />
      <input
        autoFocus
        className={styles.aiInput}
        placeholder="What should the check look for? For example: deployments with a single replica in namespaces labelled env=prod"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && send()}
        data-testid="check-ai-input"
      />
      <Button primary label="Write it" disabled={!description.trim()} onClick={send} data-testid="check-ai-send" />
      <Button plain label="Cancel" onClick={onDone} />
    </div>
  );
};

/**
 * The kinds the user may only watch namespace by namespace are listed again periodically for the
 * checks, so that their watches stay for the lists on screen: the findings of those lag.
 */
const RelistedNamespaces = observer(
  ({ budget, reads }: { budget: NamespaceWatchBudget | undefined; reads: ClusterCheckFindings["namespaceReads"] }) => {
    const reading = reads.get();

    return (
      <>
        {budget && budget.polledCount(true) > 0 ? (
          <span className={styles.note} data-testid="checks-relisted">
            {`${budget.polledCount(true).toLocaleString()} namespace lists refresh every ${formatInterval(budget.pollIntervalMs(true))} instead of being watched.`}
          </span>
        ) : null}
        {reading ? (
          <span className={styles.note} data-testid="checks-namespace-reads">
            {`Read ${reading.done.toLocaleString()} of ${reading.total.toLocaleString()} namespace lists.`}
          </span>
        ) : null}
      </>
    );
  },
);

type ChecksTab = "findings" | "ai" | "preflight" | "vulnerabilities";

const tabTitles: Record<ChecksTab, string> = {
  findings: "Findings",
  ai: "AI digest",
  preflight: "Upgrade preflight",
  vulnerabilities: "Vulnerabilities",
};

const NonInjectedClusterChecks = observer((dependencies: Dependencies) => {
  const { checks, results, customChecks, draft, preferences, openAiChat } = dependencies;
  const [hidden, setHidden] = useState<ReadonlySet<CheckSeverity>>(new Set());
  const [selectedNamespaces, setSelectedNamespaces] = useState<string[]>([]);
  const [showCleared, setShowCleared] = useState(false);
  const [askingAi, setAskingAi] = useState(false);
  const [tab, setTab] = useState<ChecksTab>("findings");

  // The checks run, every list of every namespace loaded, while this page is open.
  useEffect(() => checks.run("page"), []);
  useEffect(() => void customChecks.reloadLocal(), []);

  const findings = checks.findings.get();
  const counts = Object.fromEntries(
    checkSeverities.map((severity) => [severity, findings.filter((finding) => finding.severity === severity).length]),
  ) as Record<CheckSeverity, number>;
  const namespaces = [...new Set(findings.flatMap((finding) => (finding.namespace ? [finding.namespace] : [])))].sort();
  const isShown = (finding: Finding) =>
    !hidden.has(finding.severity) &&
    (selectedNamespaces.length === 0 || (!!finding.namespace && selectedNamespaces.includes(finding.namespace)));
  const groupByCheck = (list: readonly Finding[]) => {
    const byCheck = new Map<string, Finding[]>();

    for (const finding of list) {
      if (isShown(finding)) {
        const group = byCheck.get(finding.checkId);

        if (group) group.push(finding);
        else byCheck.set(finding.checkId, [finding]);
      }
    }

    return byCheck;
  };
  const byCheck = groupByCheck(findings);
  const shownFindings = [...byCheck.values()].flat();
  const cleared = results.cleared.get();

  const toggle = (severity: CheckSeverity) => {
    const next = new Set(hidden);

    if (next.has(severity)) next.delete(severity);
    else next.add(severity);

    setHidden(next);
  };
  const settings = preferences.clusterChecks ?? defaultClusterChecksPreferences;
  const enabledCount = checks.checks.get().filter((check) => !settings.disabled.includes(check.id)).length;

  const renderFindings = () => {
    if (!checks.isLoaded.get() && findings.length === 0) {
      return <Spinner center />;
    }

    if (findings.length === 0) {
      return (
        <div className={styles.empty}>
          <Icon material="check" big sticker />
          <p className={styles.emptyTitle}>No issues found</p>
          <p>{`${enabledCount} checks found nothing to fix in this cluster.`}</p>
        </div>
      );
    }

    return [...byCheck].map(([checkId, group]) => (
      <CheckGroup key={checkId} checkId={checkId} findings={group} dependencies={dependencies} />
    ));
  };

  return (
    <TabLayout scrollable>
      <div className={styles.page} data-testid="cluster-checks">
        <div className={styles.tabs} role="tablist">
          {(Object.keys(tabTitles) as ChecksTab[]).map((each) => (
            <button
              type="button"
              role="tab"
              key={each}
              aria-selected={tab === each}
              className={cssNames(styles.tab, { [styles.activeTab]: tab === each })}
              onClick={() => setTab(each)}
              data-testid={`checks-tab-${each}`}
            >
              {tabTitles[each]}
            </button>
          ))}
        </div>
        {tab === "ai" && <CheckModelView />}
        {tab === "preflight" && <PreflightView />}
        {tab === "vulnerabilities" && <VulnerabilitiesView />}
        {tab === "findings" && (
          <>
            <CheckModelStrip onOpen={() => setTab("ai")} />
            <div className={styles.summary}>
              {checkSeverities.map((severity) => (
                <button
                  type="button"
                  key={severity}
                  className={cssNames(styles.chip, { [styles.off]: hidden.has(severity) })}
                  onClick={() => toggle(severity)}
                  aria-pressed={!hidden.has(severity)}
                  data-testid={`checks-${severity}-count`}
                >
                  <Icon material={severityIcon[severity]} className={styles[severity]} small />
                  {`${severityLabel[severity]} ${counts[severity]}`}
                </button>
              ))}
              <NamespacesFilter
                id="checks-namespace"
                testId="checks-namespace"
                names={namespaces}
                selected={selectedNamespaces}
                onChange={setSelectedNamespaces}
              />
              <Button
                plain
                label={`Clear ${shownFindings.length} shown`}
                disabled={shownFindings.length === 0}
                onClick={() => results.clear(shownFindings)}
                tooltip="Clear the findings shown: each shows again only if it changes"
                data-testid="checks-clear-shown"
              />
              {cleared.length > 0 && (
                <Button
                  plain
                  label={`${showCleared ? "Hide" : "Show"} ${cleared.length} cleared`}
                  onClick={() => setShowCleared(!showCleared)}
                  data-testid="checks-show-cleared"
                />
              )}
              <span className={styles.toolbar}>
                <Button
                  primary
                  label="Write a check with AI"
                  onClick={() => setAskingAi(true)}
                  data-testid="checks-write-with-ai"
                />
                <Button
                  label="New check"
                  onClick={() => runInAction(() => draft.set({ text: newCheckTemplate, origin: "user" }))}
                  data-testid="checks-new"
                />
                <Button plain label="Open folder" onClick={() => void customChecks.openLocalFolder()} />
              </span>
            </div>
            <div className={styles.settingsRow}>
              <Switch
                checked={settings.background}
                onChange={(background) => runInAction(() => (preferences.clusterChecks = { ...settings, background }))}
                data-testid="checks-background"
              >
                Run in the background, to show findings in the sidebar, the lists, the details and the catalog
              </Switch>
              <span className={styles.note}>
                {`${enabledCount} checks over every namespace you can list. Nothing on the cluster is changed.`}
              </span>
              <GpuIdleSettingsField />
              <RelistedNamespaces budget={dependencies.namespaceWatchBudget} reads={checks.namespaceReads} />
            </div>
            {askingAi && <WriteWithAi openAiChat={openAiChat} onDone={() => setAskingAi(false)} />}
            <CheckEditor />
            {renderFindings()}
            {showCleared && cleared.length > 0 && (
              <>
                <div className={styles.settingsRow}>
                  <span className={styles.groupTitle}>{`Cleared (${cleared.length})`}</span>
                  <Button plain label="Restore all" onClick={() => results.restore(cleared)} />
                </div>
                {[...groupByCheck(cleared)].map(([checkId, group]) => (
                  <CheckGroup
                    key={`cleared-${checkId}`}
                    checkId={checkId}
                    findings={group}
                    dependencies={dependencies}
                    cleared
                  />
                ))}
              </>
            )}
            <SourceFiles dependencies={dependencies} />
            <TurnedOff dependencies={dependencies} />
          </>
        )}
      </div>
    </TabLayout>
  );
});

export const ClusterChecks = withInjectables<Dependencies>(NonInjectedClusterChecks, {
  getProps: (di, props) => ({
    ...props,
    checks: di.inject(clusterCheckFindingsInjectable),
    results: di.inject(checkResultsInjectable),
    customChecks: di.inject(customChecksInjectable),
    draft: di.inject(checkDraftInjectable),
    preferences: di.inject(userPreferencesStateInjectable),
    selectedUrl: di.inject(kubeSelectedUrlParamInjectable),
    toggleDetails: di.inject(toggleKubeDetailsPaneInjectable),
    explain: di.inject(explainFindingInjectable),
    openAiChat: di.inject(openAiChatInjectable),
    openTimeline: di.inject(openTimelineInjectable),
    showError: di.inject(showErrorNotificationInjectable),
    showInfo: di.inject(showShortInfoNotificationInjectable),
    namespaceWatchBudget: di.inject(clusterFrameContextForNamespacedResourcesInjectable).namespaceWatchBudget,
  }),
});
