/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { reaction, toJS } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { Input } from "../../../renderer/components/input";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import { Select } from "../../../renderer/components/select";
import { Switch } from "../../../renderer/components/switch";
import { cloudLabels } from "../common/clouds";
import styles from "./cluster-cloud-setting.module.scss";

import type { Cluster } from "../../../common/cluster/cluster";
import type { ClusterCloudPreferences } from "../common/preferences";
import type { ClusterCloudStatus } from "../common/state";

export interface ClusterCloudSettingProps {
  readonly cluster: Cluster;
  readonly requestStatus: (clusterId: string) => Promise<ClusterCloudStatus>;
  readonly retry: (clusterId: string) => Promise<ClusterCloudStatus>;
  /** The names of the profiles in the user's AWS config and credentials files. */
  readonly listAwsProfiles: () => Promise<string[]>;
}

const providers = [
  { value: "", label: "Auto (detected)" },
  { value: "generic", label: "Kubernetes: no cloud calls" },
  { value: "eks", label: "Amazon EKS" },
  { value: "gke", label: "Google GKE" },
  { value: "aks", label: "Azure AKS" },
];

const stateLabels: Record<ClusterCloudStatus["state"], string> = {
  none: "No cloud",
  off: "Off",
  unavailable: "Not available",
  idle: "Ready",
  verified: "Verified",
};

const formatTime = (time: number) => new Date(time).toLocaleString();

/** A message with its `commands` shown as code. */
export const WithCode = ({ text }: { text: string }) => (
  <>{text.split("`").map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))}</>
);

/** Reasons that the user fixes elsewhere, which trying again does not change. */
const settledReasons = new Set(["switched-off", "no-credentials"]);

/** A text setting saved as it is typed, empty for none; with suggestions, a picker that also takes any text. */
const Field = ({
  label,
  value,
  placeholder,
  testId,
  suggestions,
  onChange,
}: {
  label: string;
  value: string | undefined;
  placeholder?: string;
  testId: string;
  suggestions?: readonly string[];
  onChange: (value: string | undefined) => void;
}) => (
  <>
    <label>{label}</label>
    <Input
      theme="round-black"
      value={value ?? ""}
      placeholder={placeholder}
      data-testid={testId}
      list={suggestions?.length ? `${testId}-list` : undefined}
      onChange={(next) => onChange(next.trim() || undefined)}
    />
    {suggestions && suggestions.length > 0 && (
      <datalist id={`${testId}-list`}>
        {suggestions.map((suggestion) => (
          <option key={suggestion} value={suggestion} />
        ))}
      </datalist>
    )}
  </>
);

/** The profiles shown as buttons under the field; the rest are in the field's list. */
const profileButtons = 8;

/** The profiles of the user's AWS files, each a button that picks it. */
const ProfilePicker = ({
  profiles,
  picked,
  onPick,
}: {
  profiles: readonly string[];
  picked: string | undefined;
  onPick: (profile: string) => void;
}) => (
  <div className={styles.profiles} data-testid="cluster-cloud-aws-profiles">
    <span>Your AWS profiles:</span>
    {profiles.slice(0, profileButtons).map((profile) => (
      <button
        type="button"
        key={profile}
        className={profile === picked ? styles.picked : undefined}
        aria-pressed={profile === picked}
        onClick={() => onPick(profile)}
      >
        {profile}
      </button>
    ))}
    {profiles.length > profileButtons && <span>{`and ${profiles.length - profileButtons} more in the list`}</span>}
  </div>
);

export const ClusterCloudSetting = observer(
  ({ cluster, requestStatus, retry, listAwsProfiles }: ClusterCloudSettingProps) => {
    const [status, setStatus] = useState<ClusterCloudStatus | undefined>();
    const [awsProfiles, setAwsProfiles] = useState<string[]>([]);
    const settings: ClusterCloudPreferences = cluster.preferences.cloud ?? {};
    const update = (change: Partial<ClusterCloudPreferences>) => {
      const next = Object.fromEntries(
        Object.entries({ ...toJS(settings), ...change }).filter(([, value]) => value !== undefined && value !== false),
      );

      cluster.preferences.cloud = Object.keys(next).length ? next : undefined;
    };

    useEffect(() => {
      let live = true;
      const load = () => void requestStatus(cluster.id).then((next) => live && setStatus(next));
      // The status is read again when the settings change, and while the page stays open: it makes no cloud call.
      const stop = reaction(() => JSON.stringify(cluster.preferences.cloud ?? {}), load, { delay: 500 });
      const timer = setInterval(load, 5_000);

      load();

      return () => {
        live = false;
        stop();
        clearInterval(timer);
      };
    }, [cluster.id]);

    const provider = settings.provider ?? "";
    const showAws = provider === "eks" || status?.provider === "eks" || Boolean(settings.aws);

    // Only the names: the picker never reads a profile's values.
    useEffect(() => {
      let live = true;

      if (showAws) {
        listAwsProfiles()
          .then((names) => live && setAwsProfiles(names))
          .catch(() => {});
      }

      return () => {
        live = false;
      };
    }, [showAws]);

    const showGcp = provider === "gke" || status?.provider === "gke" || Boolean(settings.gcp);
    const problem = status?.unavailable;

    return (
      <div className={styles.setting}>
        <SubTitle title="Cloud" id="cloud" />
        <small className="hint">
          What Freelens reads of this cluster from its cloud, with the credentials its kubeconfig uses. Every call is
          listed in Preferences → Cloud, with the switches for every cluster.
        </small>

        <div className={styles.status} data-testid="cluster-cloud-status">
          <span className={styles[status?.state ?? "none"]}>{status ? stateLabels[status.state] : "…"}</span>
          <span>{status?.message && <WithCode text={status.message} />}</span>
        </div>

        {status?.cloud && (
          <dl className={styles.details}>
            <dt>Detected</dt>
            <dd>
              {cloudLabels[status.cloud]}
              {status.provider ? ` · ${status.provider.toUpperCase()}` : ""}
            </dd>
            {status.tiedBy && (
              <>
                <dt>Credentials</dt>
                <dd>{status.tiedBy}</dd>
              </>
            )}
            {status.cloudClusterName && (
              <>
                <dt>Cluster</dt>
                <dd>
                  {status.cloudClusterName}
                  {status.region ? ` · ${status.region}` : ""}
                </dd>
              </>
            )}
            {status.identity && (
              <>
                <dt>Identity</dt>
                <dd>
                  {status.identity.endpoint}, checked {formatTime(status.identity.checkedAt)}
                </dd>
              </>
            )}
            {status.posture && (
              <>
                <dt>Posture</dt>
                <dd>
                  read {formatTime(status.posture.readAt)}, next {formatTime(status.posture.nextRunAt)}
                </dd>
              </>
            )}
          </dl>
        )}

        {problem && (problem.stderr || problem.fix || problem.retryAt || !settledReasons.has(problem.reason)) && (
          <div className={styles.problem} data-testid="cluster-cloud-problem">
            {problem.stderr && <pre>{problem.stderr}</pre>}
            {problem.fix && (
              <div>
                Run: <code>{problem.fix.text}</code>
              </div>
            )}
            <div className={styles.retry}>
              <span>
                {problem.retryAt
                  ? `Tried again on its own at ${formatTime(problem.retryAt)}.`
                  : settledReasons.has(problem.reason)
                    ? ""
                    : "Not tried again until you ask."}
              </span>
              {(problem.retryAt || !settledReasons.has(problem.reason)) && (
                <Button plain label="Try again" onClick={() => void retry(cluster.id).then(setStatus)} />
              )}
            </div>
          </div>
        )}

        <Switch
          checked={settings.off !== true}
          onChange={(on) => update({ off: on ? undefined : true })}
          data-testid="cluster-cloud-on"
        >
          Cloud calls for this cluster
        </Switch>

        <div className={styles.fields}>
          <label>Provider</label>
          <Select
            id="cluster-cloud-provider"
            themeName="lens"
            options={providers}
            value={provider}
            onChange={(option) => update({ provider: option?.value || undefined })}
          />
          {showAws && (
            <>
              <Field
                label="AWS profile"
                value={settings.aws?.profile}
                placeholder={status?.profile ?? (awsProfiles.length > 0 ? "pick or type a profile" : "a profile name")}
                testId="cluster-cloud-aws-profile"
                suggestions={awsProfiles}
                onChange={(profile) => update({ aws: { ...settings.aws, profile } })}
              />
              {awsProfiles.length > 0 && (
                <>
                  <span />
                  <ProfilePicker
                    profiles={awsProfiles}
                    picked={settings.aws?.profile}
                    onPick={(profile) => update({ aws: { ...settings.aws, profile } })}
                  />
                </>
              )}
              <Field
                label="Region"
                value={settings.aws?.region}
                placeholder={status?.region ?? "the kubeconfig's"}
                testId="cluster-cloud-aws-region"
                onChange={(region) => update({ aws: { ...settings.aws, region } })}
              />
              <Field
                label="EKS cluster name"
                value={settings.aws?.clusterName}
                placeholder={status?.cloudClusterName ?? "the kubeconfig's"}
                testId="cluster-cloud-aws-cluster"
                onChange={(clusterName) => update({ aws: { ...settings.aws, clusterName } })}
              />
            </>
          )}
          {showGcp && (
            <>
              <Field
                label="Project"
                value={settings.gcp?.project}
                placeholder="the kubeconfig's"
                testId="cluster-cloud-gcp-project"
                onChange={(project) => update({ gcp: { ...settings.gcp, project } })}
              />
              <Field
                label="Location"
                value={settings.gcp?.location}
                placeholder={status?.region ?? "the kubeconfig's"}
                testId="cluster-cloud-gcp-location"
                onChange={(location) => update({ gcp: { ...settings.gcp, location } })}
              />
              <Field
                label="GKE cluster name"
                value={settings.gcp?.clusterName}
                placeholder={status?.cloudClusterName ?? "the kubeconfig's"}
                testId="cluster-cloud-gcp-cluster"
                onChange={(clusterName) => update({ gcp: { ...settings.gcp, clusterName } })}
              />
            </>
          )}
        </div>
        {(showAws || showGcp) && (
          <small className="hint">
            Leave these empty to use what the kubeconfig&apos;s credential plugin uses. Name them only for a cluster
            whose kubeconfig ties no cloud credentials, such as one that signs in with a token: Freelens never picks
            credentials on its own.
          </small>
        )}
      </div>
    );
  },
);
