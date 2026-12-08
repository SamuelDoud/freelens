/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useState } from "react";
import { Input } from "../../../renderer/components/input";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import { Select } from "../../../renderer/components/select";
import { Switch } from "../../../renderer/components/switch";
import navigateToPreferenceTabInjectable from "../../preferences/renderer/preference-navigation/navigate-to-preference-tab/navigate-to-preference-tab.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { cloudFeatures, cloudLabels, cloudPurposeLabels, readCloudIds } from "../common/clouds";
import { formatUsd } from "../common/cost-limit";
import { cloudOperations } from "../common/operations";
import { readCloudPreferences } from "../common/preferences";
import styles from "./cloud-preferences.module.scss";
import cloudUsageMirrorInjectable from "./cloud-usage-mirror.injectable";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { CloudId } from "../common/clouds";
import type { CloudLimitMode, CloudPreferences as Settings } from "../common/preferences";
import type { CloudCallRecord } from "../common/state";
import type { CloudUsageMirror } from "./cloud-usage-mirror.injectable";

interface Dependencies {
  readonly state: UserPreferencesState;
  readonly usage: CloudUsageMirror;
  readonly openAiSpending: () => void;
}

const limitModes: readonly { value: CloudLimitMode; label: string }[] = [
  { value: "scaled", label: "Scale with my clusters" },
  { value: "fixed", label: "Fixed" },
  { value: "none", label: "No billed reads" },
];

const formatTime = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

const FixedLimitInput = ({ value, onChange }: { value: number; onChange: (value: number) => void }) => {
  const [text, setText] = useState(String(value));

  return (
    <Input
      theme="round-black"
      className={styles.amount}
      value={text}
      data-testid="cloud-limit-fixed"
      onChange={(next) => {
        setText(next);

        const parsed = Number(next.trim().replace(/^\$/, ""));

        if (next.trim() && Number.isFinite(parsed) && parsed >= 0) onChange(parsed);
      }}
    />
  );
};

const CallRow = ({ call }: { call: CloudCallRecord }) => (
  <tr className={call.result === "ok" ? undefined : styles.failed}>
    <td>{formatTime(call.time)}</td>
    <td>{call.clusterName ?? ""}</td>
    <td>{cloudLabels[call.cloud]}</td>
    <td>
      <code>{call.operation}</code>
    </td>
    <td>{cloudPurposeLabels[call.purpose]}</td>
    <td>{call.billed ? formatUsd(call.costUsd ?? call.estimatedUsd ?? 0) : "free"}</td>
    <td title={call.detail}>
      {call.result === "ok" ? "ok" : `${call.result}${call.detail ? `: ${call.detail}` : ""}`}
    </td>
  </tr>
);

const NonInjectedCloudPreferences = observer(({ state, usage, openAiSpending }: Dependencies) => {
  const settings = readCloudPreferences(state.cloud);
  const current = usage.get();
  const update = (change: Partial<Settings>) => {
    state.cloud = { ...settings, ...change };
  };
  const off = !settings.enabled;
  const share = current.limitUsd > 0 ? Math.min(1, current.spentUsd / current.limitUsd) : 0;

  return (
    <div className={styles.cloud} data-testid="cloud-preferences">
      <section>
        <p className={styles.intro}>
          Freelens reads the cloud a cluster runs in with the credentials its kubeconfig already uses (the profile of{" "}
          <code>aws eks get-token</code>, the account of <code>gke-gcloud-auth-plugin</code>), and no others. It proves
          the cloud&apos;s cluster is the kubeconfig&apos;s before reading anything, only reads, never prompts, and
          keeps no credential: they stay in memory until they expire. No call is made until a feature needs one.
        </p>
        <Switch checked={settings.enabled} onChange={(enabled) => update({ enabled })} data-testid="cloud-enabled">
          Use cloud APIs
        </Switch>
      </section>

      <section>
        <SubTitle title="Clouds" />
        <div className={styles.switches}>
          {readCloudIds.map((cloud: CloudId) => (
            <Switch
              key={cloud}
              checked={settings.clouds[cloud]}
              disabled={off}
              onChange={(on) => update({ clouds: { ...settings.clouds, [cloud]: on } })}
              data-testid={`cloud-${cloud}`}
            >
              {cloudLabels[cloud]}
            </Switch>
          ))}
        </div>
      </section>

      <section>
        <SubTitle title="Features" />
        {cloudFeatures
          .filter(({ planned }) => !planned)
          .map((feature) => (
            <div key={feature.id} className={styles.feature}>
              <Switch
                checked={settings.features[feature.id]}
                disabled={off}
                onChange={(on) => update({ features: { ...settings.features, [feature.id]: on } })}
                data-testid={`cloud-feature-${feature.id}`}
              >
                {feature.label}
              </Switch>
              <small className="hint">
                {feature.description} Default: {feature.defaultOn ? "on" : "off"}.
              </small>
            </div>
          ))}
      </section>

      <section>
        <SubTitle title="Limit on billed reads" />
        <div className={styles.limit}>
          <Select
            id="cloud-limit-mode"
            themeName="lens"
            options={limitModes}
            value={settings.limit.mode}
            onChange={(option) => option && update({ limit: { ...settings.limit, mode: option.value } })}
          />
          {settings.limit.mode === "fixed" && (
            <FixedLimitInput
              value={settings.limit.fixedUsd}
              onChange={(fixedUsd) => update({ limit: { ...settings.limit, fixedUsd } })}
            />
          )}
        </div>
        <p className={styles.limitText} data-testid="cloud-limit-text">
          {current.limitText}
        </p>
        {settings.limit.mode !== "none" && (
          <div className={styles.meter} title={`${formatUsd(current.spentUsd)} of ${formatUsd(current.limitUsd)}`}>
            <div
              className={share >= 1 ? styles.meterFull : share >= 0.8 ? styles.meterHigh : styles.meterUsed}
              style={{ width: `${share * 100}%` }}
            />
          </div>
        )}
        <small className="hint">
          A month&apos;s limit for this computer, over every billed read: CloudWatch and Cloud Monitoring, at list
          price. At 80% you are told once; at 100% billed reads stop and free calls go on. The AI models have their own
          limit, in{" "}
          <a
            href="#"
            onClick={(event) => {
              event.preventDefault();
              openAiSpending();
            }}
          >
            AI spending
          </a>
          .
        </small>
      </section>

      <section>
        <SubTitle title="Every call Freelens may make" />
        <table className={`${styles.table} ${styles.operations}`} data-testid="cloud-operations">
          <thead>
            <tr>
              <th>Operation</th>
              <th>For</th>
              <th>When</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {cloudOperations
              .filter(({ planned }) => !planned)
              .map((operation) => (
                <tr key={operation.id}>
                  <td>
                    <code>{operation.id}</code>
                  </td>
                  <td>{operation.for}</td>
                  <td>{operation.when}</td>
                  <td>{operation.billing ? operation.billing.price : "free"}</td>
                </tr>
              ))}
          </tbody>
        </table>
        <small className="hint">
          Nothing else is ever sent: any other operation is refused before it leaves Freelens. Each needs only the read
          permission it is named after.
        </small>
      </section>

      <section>
        <SubTitle title={`This month${current.month ? ` (${current.month})` : ""}`} />
        {current.inventory.length === 0 ? (
          <small className="hint">No cloud call yet this month.</small>
        ) : (
          <table className={styles.table} data-testid="cloud-inventory">
            <thead>
              <tr>
                <th>Operation</th>
                <th>Calls</th>
                <th>Last</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {current.inventory.map((row) => (
                <tr key={row.operation}>
                  <td>
                    <code>{row.operation}</code>
                  </td>
                  <td>{row.count.toLocaleString()}</td>
                  <td>{formatTime(row.lastCall)}</td>
                  <td>{formatUsd(row.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <SubTitle title="Call log" />
        {current.recent.length === 0 ? (
          <small className="hint">Every cloud call shows here as it is made, refused ones too.</small>
        ) : (
          <table className={styles.table} data-testid="cloud-call-log">
            <thead>
              <tr>
                <th>Time</th>
                <th>Cluster</th>
                <th>Cloud</th>
                <th>API</th>
                <th>For</th>
                <th>Cost</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {current.recent.map((call, index) => (
                <CallRow key={`${call.time}-${index}`} call={call} />
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
});

export const CloudPreferences = withInjectables<Dependencies>(NonInjectedCloudPreferences, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    usage: di.inject(cloudUsageMirrorInjectable),
    openAiSpending: () => di.inject(navigateToPreferenceTabInjectable)("ai-spending"),
  }),
});
