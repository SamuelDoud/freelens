/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useState } from "react";
import { describeTarget } from "../../change-records/common/change-record";
import changeIdentityInjectable from "../../change-records/renderer/change-identity.injectable";
import changePipelineInjectable from "../../change-records/renderer/change-pipeline.injectable";
import { DiffView } from "../../change-records/renderer/change-preview";
import checkStoresInjectable from "../../cluster-checks/renderer/check-stores.injectable";
import clusterCheckFindingsInjectable from "../../cluster-checks/renderer/findings.injectable";
import styles from "./check-model-view.module.scss";
import { actionTargets, assessAction, checkModelVia, planAction } from "./suggested-actions";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ChangeOutcome } from "../../change-records/common/change-record";
import type { ChangeIdentity } from "../../change-records/renderer/change-identity.injectable";
import type { ChangePipeline, PreparedChange } from "../../change-records/renderer/change-pipeline";
import type { CheckStores } from "../../cluster-checks/renderer/check-stores.injectable";
import type { ClusterCheckFindings } from "../../cluster-checks/renderer/findings.injectable";
import type { ThemeAnalysis } from "../common/analysis";
import type { Theme } from "../common/themes";
import type { CheckModelRunner } from "./check-model-runner";
import type { ObjectLookup } from "./suggested-actions";

interface Props {
  readonly theme: Theme;
  readonly analysis: ThemeAnalysis;
  readonly runner: CheckModelRunner;
}

interface Dependencies {
  readonly pipeline: ChangePipeline;
  readonly identity: ChangeIdentity;
  readonly stores: CheckStores;
  readonly checks: ClusterCheckFindings;
}

type Step =
  | { readonly kind: "idle"; readonly problems?: readonly string[] }
  | { readonly kind: "preparing" }
  | {
      readonly kind: "prepared";
      readonly prepared: readonly PreparedChange[];
      readonly skipped: number;
      readonly problems: readonly string[];
      readonly flags: readonly string[];
    }
  | { readonly kind: "applying"; readonly prepared: readonly PreparedChange[]; readonly done: number }
  | {
      readonly kind: "applied";
      readonly outcomes: readonly { readonly target: string; readonly outcome: ChangeOutcome }[];
    };

const lookupIn = (stores: CheckStores): ObjectLookup => ({
  workload: (kind, namespace, name) => {
    const lists =
      kind === "Deployment"
        ? [stores.deployments]
        : kind === "StatefulSet"
          ? [stores.statefulSets]
          : kind === "DaemonSet"
            ? [stores.daemonSets]
            : kind === "Workload"
              ? [stores.deployments, stores.statefulSets, stores.daemonSets]
              : [];

    for (const store of lists) {
      const found = (store.items as KubeObject[]).find(
        (item) => item.getName() === name && (namespace === undefined || item.getNs() === namespace),
      );

      if (found) return found as never;
    }

    return undefined;
  },
});

const approveLabel = (count: number) => `Approve ${count} change${count === 1 ? "" : "s"}`;

const verdict = (prepared: PreparedChange) =>
  prepared.dryRun.result === "allowed"
    ? "Dry run: allowed"
    : prepared.dryRun.result === "denied"
      ? `Dry run: denied: ${prepared.dryRun.message ?? ""}`
      : `Dry run: ${prepared.dryRun.result}${prepared.dryRun.message ? `: ${prepared.dryRun.message}` : ""}`;

/**
 * A suggested fix of a theme: what it is, its dry run and diff for each object before the user
 * approves, and each object's outcome after. Every change goes through the change pipeline, which
 * checks locks and conflicts and records it, naming the check model and the approving user.
 */
const NonInjectedSuggestedFix = observer(
  ({ theme, analysis, runner, pipeline, identity, stores, checks }: Props & Dependencies) => {
    const [step, setStep] = useState<Step>({ kind: "idle" });
    const action = analysis.action;

    if (!action) {
      return null;
    }

    const assessment = assessAction(action, theme);
    const refused = assessment?.verdict === "refuse";

    const preview = async () => {
      setStep({ kind: "preparing" });

      const { targets, problems } = actionTargets(
        theme,
        action,
        checks.findings.get(),
        lookupIn(stores),
        runner.templates,
      );
      const plan = planAction(action, targets, checkModelVia(analysis.provider, analysis.model), Date.now());
      const prepared: PreparedChange[] = [];
      const failures = [...problems, ...plan.problems];

      for (const request of plan.requests) {
        try {
          prepared.push(await pipeline.prepare(request));
        } catch (error) {
          failures.push(`${describeTarget(request.target)}: ${String(error instanceof Error ? error.message : error)}`);
        }
      }

      setStep(
        prepared.length
          ? { kind: "prepared", prepared, skipped: plan.skipped, problems: failures, flags: plan.flags }
          : { kind: "idle", problems: failures.length ? failures : ["Nothing to change."] },
      );
    };

    const approve = async (prepared: readonly PreparedChange[]) => {
      const actor = await identity.actor().catch(() => undefined);
      const approval = {
        approvedBy: actor?.username,
        approvedAt: new Date().toISOString(),
        approval: "asked" as const,
      };
      const outcomes: { target: string; outcome: ChangeOutcome }[] = [];

      for (const [index, each] of prepared.entries()) {
        setStep({ kind: "applying", prepared, done: index });

        const target = describeTarget(each.request.target);

        if (each.dryRun.result === "denied") {
          outcomes.push({ target, outcome: (await pipeline.cancel(each, "Not made: its dry run was denied")).outcome });
          continue;
        }

        const result = await pipeline.commit(each, approval);
        const outcome = result.conflict
          ? (
              await pipeline.recordConflict(
                each,
                "The object changed since its preview: preview the fix again",
                approval,
              )
            ).outcome
          : result.outcome;

        outcomes.push({ target, outcome });
      }

      setStep({ kind: "applied", outcomes });
    };

    return (
      <div className={styles.fix} data-testid="check-model-fix">
        <div className={styles.fixHeader}>
          <Icon material="build" small />
          <span>
            <strong>Suggested fix:</strong> {action.summary}
          </span>
          <small className={styles.meta}>{`suggested by ${analysis.model || analysis.provider}`}</small>
        </div>
        {refused && (
          <div className={styles.bad} data-testid="check-model-fix-refused">
            {`Not offered: it would change ${assessment.refused.join(", ")}. Make this change yourself if it is right.`}
          </div>
        )}
        {step.kind === "idle" &&
          !refused &&
          assessment?.flags.map((flag) => (
            <div key={flag} className={styles.warning} data-testid="check-model-fix-flag">
              {flag}
            </div>
          ))}
        {step.kind === "idle" && (
          <>
            <Button
              outlined
              label="Preview"
              disabled={refused}
              onClick={() => void preview()}
              data-testid="check-model-fix-preview"
            />
            {step.problems?.map((problem) => (
              <div key={problem} className={styles.bad}>
                {problem}
              </div>
            ))}
          </>
        )}
        {step.kind === "preparing" && <div className={styles.status}>Trying the change in a dry run…</div>}
        {step.kind === "prepared" && (
          <>
            <div className={styles.status}>
              {`${step.prepared.length} object${step.prepared.length === 1 ? "" : "s"} to change${step.skipped ? `, ${step.skipped} more left out` : ""}; ${step.prepared.filter((each) => each.dryRun.result === "denied").length} denied in the dry run.`}
            </div>
            {step.flags.map((flag) => (
              <div key={flag} className={styles.warning} data-testid="check-model-fix-flag">
                {`Look at twice: ${flag}`}
              </div>
            ))}
            {step.prepared.map((each, index) => (
              <details key={each.id} open={index === 0} className={styles.preparedChange}>
                <summary className={cssNames(styles[each.dryRun.result])} data-testid="check-model-fix-dry-run">
                  {`${each.request.summary} — ${verdict(each)}${each.locks.length ? ` — locked by ${each.locks.map((lock) => lock.holderIdentity).join(", ")}` : ""}`}
                </summary>
                {each.diff && <DiffView diff={each.diff} />}
              </details>
            ))}
            {step.problems.map((problem) => (
              <div key={problem} className={styles.bad}>
                {problem}
              </div>
            ))}
            <div className={styles.actions}>
              <Button
                primary
                label={approveLabel(step.prepared.filter((each) => each.dryRun.result !== "denied").length)}
                disabled={step.prepared.every((each) => each.dryRun.result === "denied")}
                onClick={() => void approve(step.prepared)}
                data-testid="check-model-fix-approve"
              />
              <Button plain label="Cancel" onClick={() => setStep({ kind: "idle" })} />
            </div>
          </>
        )}
        {step.kind === "applying" && (
          <div className={styles.status}>{`Applying ${step.done + 1} of ${step.prepared.length}…`}</div>
        )}
        {step.kind === "applied" && (
          <div data-testid="check-model-fix-outcomes">
            <div className={styles.status}>
              {`${step.outcomes.filter(({ outcome }) => outcome.result === "succeeded").length} of ${step.outcomes.length} changed. Each is in the change records.`}
            </div>
            {step.outcomes.map(({ target, outcome }) => (
              <div key={target} className={outcome.result === "succeeded" ? styles.ok : styles.bad}>
                {`${target}: ${outcome.result}${outcome.message ? ` — ${outcome.message}` : ""}`}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  },
);

export const SuggestedFix = withInjectables<Dependencies, Props>(NonInjectedSuggestedFix, {
  getProps: (di, props) => ({
    ...props,
    pipeline: di.inject(changePipelineInjectable),
    identity: di.inject(changeIdentityInjectable),
    stores: di.inject(checkStoresInjectable),
    checks: di.inject(clusterCheckFindingsInjectable),
  }),
});
