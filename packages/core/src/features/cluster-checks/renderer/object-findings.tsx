/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import openTimelineInjectable, {
  findingTime,
  timelineObjectOf,
} from "../../timeline/renderer/open-timeline.injectable";
import navigateToChecksInjectable from "../common/navigate-to-checks.injectable";
import { relatedFindings } from "../common/related-findings";
import checkResultsInjectable from "./check-results.injectable";
import { severityIcon } from "./cluster-checks";
import styles from "./cluster-checks.module.scss";
import explainFindingInjectable from "./explain-finding.injectable";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { OpenTimeline } from "../../timeline/renderer/open-timeline.injectable";
import type { CheckResultsState } from "./check-results.injectable";
import type { ExplainFinding } from "./explain-finding.injectable";
import type { ClusterCheckFindings } from "./findings.injectable";

interface Dependencies {
  readonly checks: ClusterCheckFindings;
  readonly results: CheckResultsState;
  readonly explain: ExplainFinding;
  readonly navigateToChecks: () => void;
  readonly openTimeline: OpenTimeline;
}

/** The objects a namespace's details list findings of at most, the rest counted. */
const shownInNamespace = 10;

/**
 * What the checks found about an object, at the top of its details: its own findings, those of the
 * pods of a workload, or those of everything in a namespace, each to clear.
 */
const NonInjectedObjectFindings = observer(
  ({ object, checks, results, explain, navigateToChecks, openTimeline }: Dependencies & { object: KubeObject }) => {
    const target = {
      kind: object.kind,
      name: object.getName(),
      namespace: object.getNs(),
      uid: object.getId(),
    };
    const findings = relatedFindings(target, results.visible.get());

    if (findings.length === 0) {
      return null;
    }

    const shown = object.kind === "Namespace" ? findings.slice(0, shownInNamespace) : findings;
    // The timeline in these details, when the object has one, or the namespace's.
    const timeline = timelineObjectOf({ ...target, selfLink: object.selfLink });

    return (
      <div
        className={cssNames(styles.detailsFindings, {
          [styles.critical]: findings.some((f) => f.severity === "critical"),
        })}
        data-testid="object-check-findings"
      >
        {shown.map((finding, index) => {
          const check = checks.checkById.get().get(finding.checkId);
          const about = finding.uid === target.uid ? "" : `${finding.kind} ${finding.name}: `;

          return (
            <p key={`${finding.checkId}-${finding.uid}-${index}`} className={styles.detailsFinding}>
              <Icon material={severityIcon[finding.severity]} className={styles[finding.severity]} small />{" "}
              <b>{check?.title ?? finding.checkId}</b>
              {check && <Icon material="info_outline" small className={styles.remedyIcon} tooltip={check.remedy} />}
              {`: ${about}${finding.message}`}
              <Icon
                material="done"
                small
                className={styles.remedyIcon}
                tooltip="Clear: it shows again only if it changes"
                onClick={() => results.clear([finding])}
                data-testid="object-finding-clear"
              />
            </p>
          );
        })}
        {findings.length > shown.length && <p>{`and ${findings.length - shown.length} more`}</p>}
        <Button
          plain
          label={findings.length === 1 ? "Clear" : `Clear all ${findings.length}`}
          onClick={() => results.clear(findings)}
          data-testid="object-findings-clear-all"
        />
        <Button
          plain
          label="Explain with AI"
          onClick={() => void explain(findings[0])}
          data-testid="object-findings-explain"
        />
        {timeline && (
          <Button
            plain
            label="What changed before this"
            onClick={() =>
              openTimeline({
                ...timeline,
                // The details of the object are open already; a namespace's are not.
                selfLink: timeline.object.kind === object.kind ? undefined : timeline.selfLink,
                at: findingTime(findings[0], Date.now()),
              })
            }
            data-testid="object-findings-timeline"
          />
        )}
        <Button plain label="All findings" onClick={navigateToChecks} />
      </div>
    );
  },
);

export const ObjectFindings = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedObjectFindings, {
  getProps: (di, props) => ({
    ...props,
    checks: di.inject(clusterCheckFindingsInjectable),
    results: di.inject(checkResultsInjectable),
    explain: di.inject(explainFindingInjectable),
    openTimeline: di.inject(openTimelineInjectable),
    // Resolved on click: a details panel renders in tests without routing.
    navigateToChecks: () => di.inject(navigateToChecksInjectable)(),
  }),
});
