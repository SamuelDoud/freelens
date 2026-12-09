/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { showErrorNotificationInjectable, showShortInfoNotificationInjectable } from "@freelensapp/notifications";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import { useState } from "react";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { Select } from "../../../renderer/components/select";
import { Switch } from "../../../renderer/components/switch";
import { modelsFor } from "../../ai-chat/common/models";
import { defaultAiChatPreferences, isOpenAiConfigured } from "../../ai-chat/common/preferences";
import { aiProviderIds, aiProviderLabels, isAiCliProviderId } from "../../ai-chat/common/providers";
import aiDiscoveryMirrorInjectable from "../../ai-chat/renderer/discovery.injectable";
import { metersOf, SpendMeter } from "../../ai-spending/renderer/spend-meter-view";
import aiSpendingMirrorInjectable from "../../ai-spending/renderer/spending-mirror.injectable";
import checkDraftInjectable from "../../cluster-checks/renderer/check-draft.injectable";
import customChecksInjectable from "../../cluster-checks/renderer/custom-checks.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { explanationOf } from "../common/analysis";
import { suggestCheapModel } from "../common/preferences";
import { rankThemes } from "../common/themes";
import checkModelInjectable from "./check-model.injectable";
import styles from "./check-model-view.module.scss";
import checkSuggesterInjectable from "./check-suggestions.injectable";
import { SuggestedFix } from "./suggested-fix";

import type { DiContainerForInjection } from "@ogre-tools/injectable";
import type { IObservableValue } from "mobx";

import type { AiDiscoveryMirror } from "../../ai-chat/renderer/discovery.injectable";
import type { AiSpendingMirror } from "../../ai-spending/renderer/spending-mirror.injectable";
import type { CheckDraft } from "../../cluster-checks/renderer/check-draft.injectable";
import type { CustomChecks } from "../../cluster-checks/renderer/custom-checks.injectable";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { ClusterDigest } from "../common/analysis";
import type { AiCheckModelPreferences } from "../common/preferences";
import type { CheckProposal } from "../common/suggest-checks";
import type { CheckModelRunner, CheckModelStatus } from "./check-model-runner";
import type { CheckSuggester } from "./check-suggestions.injectable";

interface Dependencies {
  readonly clusterId: string;
  readonly runner: CheckModelRunner;
  readonly suggester: CheckSuggester;
  readonly preferences: UserPreferencesState;
  readonly discovery: AiDiscoveryMirror;
  readonly spending: AiSpendingMirror;
  readonly customChecks: CustomChecks;
  readonly draft: IObservableValue<CheckDraft | undefined>;
  readonly showInfo: (message: string) => void;
  readonly showError: (message: string) => void;
}

const settingsOf = (preferences: UserPreferencesState) => (preferences.aiChat ?? defaultAiChatPreferences).checkModel;

const updateSettings = (preferences: UserPreferencesState, changes: Partial<AiCheckModelPreferences>) =>
  runInAction(() => {
    const aiChat = preferences.aiChat ?? defaultAiChatPreferences;

    preferences.aiChat = { ...aiChat, checkModel: { ...aiChat.checkModel, ...changes } };
  });

const time = (at?: number) => (at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");

const describeStatus = (status: CheckModelStatus) => {
  const next = status.nextRunAt ? `next run ${time(status.nextRunAt)}` : "";
  const last = status.lastRunAt ? `last run ${time(status.lastRunAt)}` : "";

  switch (status.state) {
    case "off":
      return "Off for this cluster";
    case "running":
      return status.message ?? "Running";
    default:
      return [status.message, last, next].filter(Boolean).join(" · ");
  }
};

const modelLabel = (settings: AiCheckModelPreferences, preferences: UserPreferencesState) =>
  `${settings.provider === "openai" ? (preferences.aiChat ?? defaultAiChatPreferences).openAiLabel : aiProviderLabels[settings.provider]}, ${settings.model || "default model"}`;

/** The check model on the Findings tab: on or off, its state and its spending, one click from the digest. */
const NonInjectedCheckModelStrip = observer(
  ({ clusterId, runner, preferences, spending, onOpen }: Dependencies & { onOpen: () => void }) => {
    const settings = settingsOf(preferences);
    const on = settings.clusters[clusterId] === true;
    const status = runner.status.get();
    const digest = runner.state.get().digests[0];

    return (
      <div className={styles.strip} data-testid="check-model-strip">
        <Icon material="smart_toy" small />
        <strong>AI check model</strong>
        <Switch
          checked={on}
          onChange={(checked) =>
            updateSettings(preferences, { clusters: { ...settings.clusters, [clusterId]: checked } })
          }
          data-testid="check-model-switch"
        >
          {on ? "On" : "Off"}
        </Switch>
        <span className={styles.status}>
          {on ? describeStatus(status) : "Groups findings and events into themes, writes a digest and suggests fixes"}
        </span>
        {on && <small className={styles.meta}>{modelLabel(settings, preferences)}</small>}
        {on && (
          <SpendMeter
            meters={metersOf(spending.get(), settings.provider, "background")}
            testId="check-model-spend-meter"
          />
        )}
        <Button
          plain
          label={digest ? "Open the digest" : "AI digest"}
          onClick={onOpen}
          data-testid="check-model-open"
        />
      </div>
    );
  },
);

const DigestView = ({ digest }: { digest: ClusterDigest }) => (
  <div className={styles.digest} data-testid="check-model-digest">
    <p>{digest.summary}</p>
    {digest.regressions.length > 0 && (
      <>
        <div className={styles.listTitle}>Worse</div>
        <ul>
          {digest.regressions.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </>
    )}
    {digest.improvements.length > 0 && (
      <>
        <div className={styles.listTitle}>Better</div>
        <ul>
          {digest.improvements.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </>
    )}
    <small className={styles.meta}>
      {`${new Date(digest.at).toLocaleString()} · ${digest.findings} findings and ${digest.events} Warning Events in ${digest.themes} themes · ${digest.model || digest.provider}`}
    </small>
  </div>
);

const ProposalView = observer(({ proposal, dependencies }: { proposal: CheckProposal; dependencies: Dependencies }) => {
  const { customChecks, draft, suggester, showInfo, showError } = dependencies;
  const [namespace, setNamespace] = useState("default");
  const valid = proposal.test && proposal.test.problems.length === 0;
  const act = async (what: () => Promise<string>) => {
    try {
      showInfo(await what());
      suggester.dismiss(proposal.name);
    } catch (error) {
      showError(String(error instanceof Error ? error.message : error));
    }
  };

  return (
    <div className={styles.proposal} data-testid={`check-proposal-${proposal.name}`}>
      <div className={styles.proposalHeader}>
        <Icon material={valid ? "check_circle" : "error_outline"} small className={valid ? styles.ok : styles.bad} />
        <code>{proposal.name}</code>
        <span className={styles.status}>
          {proposal.test
            ? valid
              ? `Valid: ${proposal.test.findings} findings over ${proposal.test.objects} objects`
              : `Not valid: ${proposal.test.problems[0]}`
            : "Not tested"}
        </span>
      </div>
      <p>{proposal.why}</p>
      <details>
        <summary>YAML</summary>
        <pre>{proposal.yaml}</pre>
      </details>
      <div className={styles.actions}>
        <Button
          primary
          label="Save to my checks"
          disabled={!valid}
          onClick={() => act(async () => `Saved as ${await customChecks.saveLocal(proposal.yaml, proposal.name)}`)}
          data-testid="check-proposal-save"
        />
        <input
          className={styles.namespace}
          value={namespace}
          onChange={(event) => setNamespace(event.target.value)}
          aria-label="Namespace to share in"
        />
        <Button
          label="Share in the cluster"
          disabled={!valid || !namespace.trim()}
          onClick={() =>
            act(async () => {
              await customChecks.shareInCluster(proposal.yaml, proposal.name, namespace.trim());

              return `Shared as a ConfigMap in ${namespace.trim()}`;
            })
          }
        />
        <Button
          plain
          label="Edit"
          onClick={() => runInAction(() => draft.set({ text: proposal.yaml, origin: "ai" }))}
        />
        <Button plain label="Dismiss" onClick={() => suggester.dismiss(proposal.name)} />
      </div>
    </div>
  );
});

const NonInjectedCheckModelView = observer((dependencies: Dependencies) => {
  const { clusterId, runner, suggester, preferences, discovery, spending } = dependencies;
  const settings = settingsOf(preferences);
  const on = settings.clusters[clusterId] === true;
  const status = runner.status.get();
  const state = runner.state.get();
  const [historyIndex, setHistoryIndex] = useState(0);
  const digest = state.digests[historyIndex];
  const discovered = discovery.get();
  const aiChat = preferences.aiChat ?? defaultAiChatPreferences;
  const providers = aiProviderIds.filter((id) =>
    id === "openai" ? isOpenAiConfigured(aiChat) : discovered[id].state === "found",
  );
  const models = modelsFor(
    settings.provider,
    isAiCliProviderId(settings.provider) ? discovered[settings.provider].models : [],
    aiChat.providers[settings.provider].extraModels,
  );
  const cheap = suggestCheapModel(models);
  const themes = rankThemes(runner.themes.get(), Date.now());
  const suggestions = suggester.suggestions.get();
  const suggesting = suggester.status.get();

  return (
    <div className={styles.view} data-testid="check-model-view">
      <section className={styles.header}>
        <Switch
          checked={on}
          onChange={(checked) =>
            updateSettings(preferences, { clusters: { ...settings.clusters, [clusterId]: checked } })
          }
          data-testid="check-model-view-switch"
        >
          AI check model for this cluster
        </Switch>
        <Select
          id="check-model-provider"
          options={providers.map((id) => ({
            value: id,
            label: id === "openai" ? aiChat.openAiLabel : aiProviderLabels[id],
          }))}
          value={settings.provider}
          onChange={(option) => {
            const provider = aiProviderIds.find((id) => id === option?.value);

            if (provider) updateSettings(preferences, { provider, model: "" });
          }}
        />
        <Select
          id="check-model-model"
          isCreatable
          options={[
            { value: "", label: "default" },
            ...models.map((model) => ({ value: model.id, label: model.name })),
          ]}
          value={settings.model}
          onChange={(option) => updateSettings(preferences, { model: option?.value ?? "" })}
        />
        {cheap && settings.model !== cheap.id && (
          <Button
            plain
            label={`Use ${cheap.name}: cheap enough to run on a schedule`}
            onClick={() => updateSettings(preferences, { model: cheap.id })}
          />
        )}
        <SpendMeter meters={metersOf(spending.get(), settings.provider, "background")} label="Background" />
      </section>
      <section className={styles.statusRow}>
        <span className={cssNames(styles.status, styles[status.state])} data-testid="check-model-status">
          {on
            ? describeStatus(status)
            : "Off for this cluster. It runs only while Freelens is connected to the cluster, on a schedule and when the findings change, within the AI spending limits."}
        </span>
        <Button
          label="Run now"
          disabled={!on || runner.isRunning}
          onClick={() => void runner.run("manual")}
          data-testid="check-model-run"
        />
        <Button
          label="Suggest checks"
          disabled={suggesting.running}
          onClick={() => void suggester.run()}
          data-testid="check-model-suggest-checks"
        />
        <small className={styles.meta}>
          {`Caps: ${settings.themesPerRun} themes and ${settings.tokensPerRun.toLocaleString()} tokens a run, ${settings.themesPerDay} themes and ${settings.tokensPerDay.toLocaleString()} tokens a day · today ${state.day.themes} themes, ${state.day.tokens.toLocaleString()} tokens`}
        </small>
      </section>

      {(suggesting.running || suggesting.message || suggestions?.proposals.length) && (
        <section className={styles.section} data-testid="check-suggestions">
          <h3>Suggested checks</h3>
          {suggesting.message && <div className={styles.status}>{suggesting.message}</div>}
          {suggestions?.proposals.map((proposal) => (
            <ProposalView key={proposal.name} proposal={proposal} dependencies={dependencies} />
          ))}
        </section>
      )}

      <section className={styles.section}>
        <div className={styles.titleRow}>
          <h3>Digest</h3>
          {state.digests.length > 1 && (
            <Select
              id="check-model-history"
              aria-label="Earlier digests"
              options={state.digests.map((each, index) => ({
                value: index,
                label: new Date(each.at).toLocaleString(),
              }))}
              value={historyIndex}
              onChange={(option) => setHistoryIndex(option?.value ?? 0)}
            />
          )}
        </div>
        {digest ? <DigestView digest={digest} /> : <p className={styles.status}>No digest yet.</p>}
      </section>

      <section className={styles.section}>
        <h3>{`Themes${themes.length ? ` (top ${themes.length})` : ""}`}</h3>
        {themes.length === 0 && <p className={styles.status}>The themes show after the first run.</p>}
        {themes.map((theme) => {
          const analysis = state.analyses[theme.signature];
          const explanation = explanationOf(theme, analysis);

          return (
            <div key={theme.signature} className={styles.theme} data-testid="check-model-theme">
              <div className={styles.themeHeader}>
                <Icon
                  small
                  material={
                    theme.severity === "critical" ? "error" : theme.severity === "warning" ? "warning_amber" : "info"
                  }
                  className={styles[theme.severity]}
                />
                <strong>{runner.titleOf(theme)}</strong>
                <span className={styles.count}>{theme.count}</span>
                <span className={styles.status}>
                  {[
                    theme.source === "event" ? "events" : "findings",
                    theme.namespace,
                    theme.workload && `${theme.workload.kind} ${theme.workload.name}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {analysis && (
                  <Icon
                    small
                    material="refresh"
                    tooltip="Analyse again at the next run"
                    onClick={() => runner.forget(theme.signature)}
                    data-testid="check-model-theme-forget"
                  />
                )}
              </div>
              <div className={styles.template}>{theme.template}</div>
              {explanation.kind === "explained" && analysis ? (
                <div className={styles.analysis}>
                  <p>{explanation.summary}</p>
                  {explanation.cause && <p className={styles.cause}>{`Likely cause: ${explanation.cause}`}</p>}
                  {analysis.action && <SuggestedFix theme={theme} analysis={analysis} runner={runner} />}
                </div>
              ) : explanation.kind === "unclassified" ? (
                <div className={styles.analysis} data-testid="check-model-unclassified">
                  <p>{explanation.text}</p>
                  {explanation.message !== theme.template && <p className={styles.cause}>{explanation.message}</p>}
                </div>
              ) : (
                <small className={styles.meta}>Not analysed yet</small>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
});

const getProps = (di: DiContainerForInjection) => ({
  clusterId: di.inject(hostedClusterIdInjectable) ?? "",
  runner: di.inject(checkModelInjectable),
  suggester: di.inject(checkSuggesterInjectable),
  preferences: di.inject(userPreferencesStateInjectable),
  discovery: di.inject(aiDiscoveryMirrorInjectable),
  spending: di.inject(aiSpendingMirrorInjectable),
  customChecks: di.inject(customChecksInjectable),
  draft: di.inject(checkDraftInjectable),
  showInfo: di.inject(showShortInfoNotificationInjectable),
  showError: di.inject(showErrorNotificationInjectable),
});

export const CheckModelView = withInjectables<Dependencies>(NonInjectedCheckModelView, {
  getProps: (di, props) => ({ ...props, ...getProps(di) }),
});

export const CheckModelStrip = withInjectables<Dependencies, { onOpen: () => void }>(NonInjectedCheckModelStrip, {
  getProps: (di, props) => ({ ...props, ...getProps(di) }),
});
