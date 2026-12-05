/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { showErrorNotificationInjectable, showShortInfoNotificationInjectable } from "@freelensapp/notifications";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useState } from "react";
import { Input } from "../../../renderer/components/input";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import { Select } from "../../../renderer/components/select";
import { defaultAiChatPreferences } from "../../ai-chat/common/preferences";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { aiFeatureLabels } from "../common/accounting";
import { defaultSubscriptionTokenCap } from "../common/preferences";
import { builtinModelPrices, priceKeyOf } from "../common/prices";
import { aiSourceKindLabels, aiSourceKinds } from "../common/sources";
import { exportAiLedgerChannel } from "../common/state";
import { metersOf, SpendMeter } from "./spend-meter-view";
import aiSpendingMirrorInjectable from "./spending-mirror.injectable";
import styles from "./spending-preferences.module.scss";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { AiLedgerEntry } from "../common/accounting";
import type { AiSourceSettings, AiSpendingPreferences as Settings } from "../common/preferences";
import type { AiModelPrice } from "../common/prices";
import type { AiSourceId, AiSourceKind } from "../common/sources";
import type { AiSourceState } from "../common/state";
import type { AiSpendingMirror } from "./spending-mirror.injectable";

interface Dependencies {
  readonly state: UserPreferencesState;
  readonly spending: AiSpendingMirror;
  readonly exportLedger: () => Promise<{ file?: string; count: number }>;
  readonly showInfo: (message: string) => void;
  readonly showError: (message: string) => void;
}

const parseAmount = (text: string): number | null | undefined => {
  const trimmed = text.trim().replace(/^\$/, "").replace(/%$/, "").replace(/[, _]/g, "");

  if (!trimmed) {
    return null;
  }

  const value = Number(trimmed);

  return Number.isFinite(value) && value >= 0 ? value : undefined;
};

/** A limit typed as text: empty is no limit; what is not a number is left as typed, and not saved. */
const LimitInput = ({
  value,
  onChange,
  placeholder = "No limit",
  testId,
}: {
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  placeholder?: string;
  testId: string;
}) => {
  const [text, setText] = useState(value === null || value === undefined ? "" : String(value));

  return (
    <Input
      theme="round-black"
      className={styles.amount}
      placeholder={placeholder}
      value={text}
      data-testid={testId}
      onChange={(next) => {
        setText(next);

        const parsed = parseAmount(next);

        if (parsed !== undefined) onChange(parsed);
      }}
    />
  );
};

const formatTokens = (count: number) =>
  count >= 1_000_000
    ? `${(count / 1_000_000).toFixed(1)}M`
    : count >= 1000
      ? `${Math.round(count / 1000)}k`
      : `${count}`;

const LedgerRow = ({ entry }: { entry: AiLedgerEntry }) => {
  const tokens = entry.tokens.input + entry.tokens.output + entry.tokens.cacheWrite;

  return (
    <tr>
      <td>{new Date(entry.time).toLocaleString()}</td>
      <td>{entry.source}</td>
      <td className={styles.model}>{entry.model || "default"}</td>
      <td>{aiFeatureLabels[entry.feature] ?? entry.feature}</td>
      <td>{entry.clusterName ?? ""}</td>
      <td className={styles.number}>{entry.event && entry.event !== "failed" ? "" : formatTokens(tokens)}</td>
      <td className={styles.number}>
        {entry.event && entry.event !== "failed"
          ? entry.event
          : entry.event === "failed"
            ? "failed"
            : entry.costUsd !== undefined
              ? `$${entry.costUsd.toFixed(4)}${entry.cost === "estimated" ? " (est.)" : ""}`
              : (entry.planShare ?? []).map((part) => `${(part.share * 100).toFixed(1)}% ${part.window}`).join(", ")}
      </td>
    </tr>
  );
};

const PriceRow = ({
  model,
  price,
  custom,
  onChange,
  onRemove,
}: {
  model: string;
  price: AiModelPrice;
  custom: boolean;
  onChange: (price: AiModelPrice) => void;
  onRemove?: () => void;
}) => (
  <tr data-testid={`ai-price-${model}`}>
    <td className={styles.model}>
      {model}
      {custom && <span className={styles.tag}>yours</span>}
    </td>
    {(["input", "output", "cacheRead"] as const).map((field) => (
      <td key={field}>
        <LimitInput
          value={price[field]}
          placeholder={field === "cacheRead" ? "as input" : ""}
          testId={`ai-price-${model}-${field}`}
          onChange={(value) =>
            onChange({ ...price, [field]: value ?? (field === "cacheRead" ? undefined : 0) } as AiModelPrice)
          }
        />
      </td>
    ))}
    <td>{onRemove && <Button plain label="Remove" onClick={onRemove} />}</td>
  </tr>
);

const sourceNote = (source: AiSourceState, settings: Settings) => {
  switch (source.kind) {
    case "subscription":
      return source.reportsPlanUsage
        ? "Reports how much of its plan is used: the percentage applies to each window it reports."
        : `Has not reported how much of its plan is used: background work is capped at ${formatTokens(
            settings.sources[source.id]?.tokenCap ?? defaultSubscriptionTokenCap,
          )} tokens per 5 hours instead.`;
    case "pay-per-use":
      return source.id === "claude"
        ? "Reports the cost of each run."
        : "Costed from the price list below; a model without a price needs one, or a token cap.";
    case "local":
      return "Costs nothing per token.";
  }
};

const NonInjectedAiSpendingPreferences = observer(
  ({ state, spending, exportLedger, showInfo, showError }: Dependencies) => {
    const aiChat = state.aiChat ?? defaultAiChatPreferences;
    const settings = aiChat.spending;
    const current = spending.get();
    const [newModel, setNewModel] = useState("");
    const update = (changes: Partial<Settings>) => {
      state.aiChat = { ...aiChat, spending: { ...settings, ...changes } };
    };
    const updateSource = (id: AiSourceId, changes: Partial<AiSourceSettings>) => {
      const next = { ...settings.sources[id], ...changes };

      update({
        sources: {
          ...settings.sources,
          [id]: Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)),
        },
      });
    };
    const setPrice = (model: string, price: AiModelPrice | undefined) => {
      const prices = { ...settings.prices };

      if (price) prices[model] = price;
      else delete prices[model];

      update({ prices });
    };
    const sources = current.sources.filter((source) => source.available);
    const userPriceKeys = new Set(Object.keys(settings.prices).map(priceKeyOf));
    const builtinRows = Object.entries(builtinModelPrices).filter(([model]) => !userPriceKeys.has(priceKeyOf(model)));

    return (
      <div className={styles.spending} data-testid="ai-spending-preferences">
        <section>
          <p className={styles.intro}>
            One limit for every cluster. Background AI work (the check model, suggested fixes, &quot;Suggest
            checks&quot;, skill generation) stops first, at its limit, and does not start a run that would go past it.
            Chats are warned at 80% of their limit and stop at 100% until you let them go on. Freelens never stops a
            change that is being applied. Defaults: background work $10 a month on pay-per-use sources, 20% of a
            subscription; local models unlimited; chats metered but not limited.
          </p>
        </section>

        <section>
          <SubTitle title="Sources" />
          {sources.length === 0 && (
            <small className="hint">No model source is installed or set up: see Preferences → AI.</small>
          )}
          {sources.map((source) => (
            <div key={source.id} className={styles.source} data-testid={`ai-spending-source-${source.id}`}>
              <div className={styles.sourceName}>{source.label}</div>
              <Select
                id={`ai-spending-kind-${source.id}`}
                themeName="lens"
                options={[
                  {
                    value: "",
                    label: `Detected: ${source.detected ? aiSourceKindLabels[source.detected.kind] : "unknown, taken as pay per use"}`,
                  },
                  ...aiSourceKinds.map((kind) => ({ value: kind, label: aiSourceKindLabels[kind] })),
                ]}
                value={source.overridden ? source.kind : ""}
                onChange={(option) =>
                  updateSource(source.id, { kind: (option?.value || undefined) as AiSourceKind | undefined })
                }
              />
              <div className={styles.sourceMeters}>
                <SpendMeter meters={metersOf(current, source.id, "background")} label="Background" />
                <SpendMeter meters={metersOf(current, source.id, "chat")} label="Chats" />
              </div>
              <small className={styles.sourceNote}>
                {source.detected?.detail ? `${source.detected.detail}. ` : ""}
                {sourceNote(source, settings)}
              </small>
              {source.kind !== "local" && (source.kind === "pay-per-use" || !source.reportsPlanUsage) && (
                <label className={styles.inline}>
                  <span>{source.kind === "subscription" ? "Token cap per 5 hours" : "Token cap per month"}</span>
                  <LimitInput
                    value={settings.sources[source.id]?.tokenCap}
                    placeholder={source.kind === "subscription" ? formatTokens(defaultSubscriptionTokenCap) : "None"}
                    testId={`ai-spending-token-cap-${source.id}`}
                    onChange={(tokenCap) => updateSource(source.id, { tokenCap: tokenCap ?? undefined })}
                  />
                </label>
              )}
            </div>
          ))}
        </section>

        <section>
          <SubTitle title="Pay per use: US dollars a month" />
          <div className={styles.limits}>
            <label>Background work</label>
            <LimitInput
              value={settings.payPerUse.background}
              testId="ai-spending-ppu-background"
              onChange={(background) => update({ payPerUse: { ...settings.payPerUse, background } })}
            />
            <label>Chats</label>
            <LimitInput
              value={settings.payPerUse.chats}
              testId="ai-spending-ppu-chats"
              onChange={(chats) => update({ payPerUse: { ...settings.payPerUse, chats } })}
            />
            <label>Everything together</label>
            <LimitInput
              value={settings.payPerUse.overall}
              testId="ai-spending-ppu-overall"
              onChange={(overall) => update({ payPerUse: { ...settings.payPerUse, overall } })}
            />
            <label>The month starts on day</label>
            <LimitInput
              value={settings.resetDay}
              placeholder="1"
              testId="ai-spending-reset-day"
              onChange={(day) => update({ resetDay: day === null ? 1 : Math.min(28, Math.max(1, Math.round(day))) })}
            />
          </div>
        </section>

        <section>
          <SubTitle title="Subscription: percent of each usage window of the plan" />
          <div className={styles.limits}>
            <label>Background work</label>
            <LimitInput
              value={settings.subscription.background}
              testId="ai-spending-sub-background"
              onChange={(background) =>
                update({
                  subscription: {
                    ...settings.subscription,
                    background: background === null ? null : Math.min(100, background),
                  },
                })
              }
            />
            <label>Chats</label>
            <LimitInput
              value={settings.subscription.chats}
              testId="ai-spending-sub-chats"
              onChange={(chats) =>
                update({
                  subscription: { ...settings.subscription, chats: chats === null ? null : Math.min(100, chats) },
                })
              }
            />
          </div>
          <small className="hint">
            Freelens measures its share of a window by how much the plan&apos;s usage rises during its own runs. Using
            the same plan elsewhere at that moment counts against Freelens.
          </small>
        </section>

        <section>
          <SubTitle title="Local: tokens an hour" />
          <div className={styles.limits}>
            <label>Background work</label>
            <LimitInput
              value={settings.local.background}
              testId="ai-spending-local-background"
              onChange={(background) => update({ local: { ...settings.local, background } })}
            />
            <label>Chats</label>
            <LimitInput
              value={settings.local.chats}
              testId="ai-spending-local-chats"
              onChange={(chats) => update({ local: { ...settings.local, chats } })}
            />
          </div>
        </section>

        <section>
          <SubTitle title="Prices: US dollars per million tokens" />
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Model</th>
                <th>Input</th>
                <th>Output</th>
                <th>Cache read</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {Object.entries(settings.prices).map(([model, price]) => (
                <PriceRow
                  key={`user-${model}`}
                  model={model}
                  price={price}
                  custom
                  onChange={(next) => setPrice(model, next)}
                  onRemove={() => setPrice(model, undefined)}
                />
              ))}
              {builtinRows.map(([model, price]) => (
                <PriceRow
                  key={`builtin-${model}`}
                  model={model}
                  price={price}
                  custom={false}
                  onChange={(next) => setPrice(model, next)}
                />
              ))}
            </tbody>
          </table>
          <div className={styles.row}>
            <Input
              theme="round-black"
              placeholder="Another model, as the source names it"
              value={newModel}
              onChange={setNewModel}
              data-testid="ai-price-new-model"
            />
            <Button
              plain
              label="Add a price"
              disabled={!newModel.trim()}
              onClick={() => {
                setPrice(newModel.trim(), { input: 0, output: 0 });
                setNewModel("");
              }}
            />
          </div>
          <small className="hint">
            The built-in prices are the providers&apos; list prices. A changed price is yours and replaces the built-in
            one.
          </small>
        </section>

        <section>
          <div className={styles.row}>
            <SubTitle title="Usage ledger" />
            <Button
              plain
              label="Export as CSV"
              data-testid="ai-spending-export"
              onClick={async () => {
                try {
                  const { file, count } = await exportLedger();

                  if (file) showInfo(`Exported ${count} entries to ${file}`);
                } catch (error) {
                  showError(String(error instanceof Error ? error.message : error));
                }
              }}
            />
          </div>
          {current.recent.length === 0 ? (
            <small className="hint">Nothing yet: every model run of Freelens is written here, on this computer.</small>
          ) : (
            <table className={styles.table} data-testid="ai-spending-ledger">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Source</th>
                  <th>Model</th>
                  <th>For</th>
                  <th>Cluster</th>
                  <th>Tokens</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {current.recent.map((entry, index) => (
                  <LedgerRow key={`${entry.time}-${index}`} entry={entry} />
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    );
  },
);

export const AiSpendingPreferences = withInjectables<Dependencies>(NonInjectedAiSpendingPreferences, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    spending: di.inject(aiSpendingMirrorInjectable),
    exportLedger: () => di.inject(requestFromChannelInjectionToken)(exportAiLedgerChannel),
    showInfo: di.inject(showShortInfoNotificationInjectable),
    showError: di.inject(showErrorNotificationInjectable),
  }),
});
