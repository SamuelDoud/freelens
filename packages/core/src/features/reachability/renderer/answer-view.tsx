/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { describeEndpoint, describePolicyRef, describePort, policyKey } from "../common/model";
import styles from "./reachability.module.scss";

import type { DirectionResult, Verdict } from "../common/evaluate";
import type { Endpoint, PolicyRef } from "../common/model";
import type { CheckAnswer } from "./check";

interface AnswerViewProps {
  readonly answer: CheckAnswer;
  readonly notes: readonly string[];
  readonly onOpenPolicy: (ref: PolicyRef) => void;
}

const Verdictbadge = ({ allowed }: { allowed: boolean }) => (
  <span className={cssNames(styles.badge, allowed ? styles.allowed : styles.denied)}>
    {allowed ? "Allowed" : "Denied"}
  </span>
);

const PolicyLinks = ({ refs, onOpen }: { refs: readonly PolicyRef[]; onOpen: (ref: PolicyRef) => void }) => (
  <ul className={styles.policies}>
    {refs.map((ref) => (
      <li key={policyKey(ref)}>
        <button type="button" className={styles.link} onClick={() => onOpen(ref)}>
          {describePolicyRef(ref)}
        </button>
      </li>
    ))}
  </ul>
);

const sideTitle = (result: DirectionResult, endpoint: Endpoint) =>
  `${result.direction === "egress" ? "Egress of" : "Ingress of"} ${describeEndpoint(endpoint)}`;

const DirectionView = ({
  result,
  endpoint,
  onOpenPolicy,
}: {
  result: DirectionResult;
  endpoint: Endpoint;
  onOpenPolicy: (ref: PolicyRef) => void;
}) => (
  <div className={styles.side} data-testid={`reachability-${result.direction}`}>
    <div className={styles.sideTitle}>
      <Icon
        material={result.allowed ? "check_circle" : "block"}
        small
        className={result.allowed ? styles.ok : styles.bad}
      />{" "}
      {sideTitle(result, endpoint)}
    </div>
    <p>{result.reason}</p>
    {result.applies && (
      <>
        <div className={styles.label}>Selected by</div>
        {result.selectedBy.length ? (
          <PolicyLinks refs={result.selectedBy} onOpen={onOpenPolicy} />
        ) : (
          <p className={styles.muted}>No policy.</p>
        )}
      </>
    )}
    {result.decidedBy?.rule && (
      <>
        <div className={styles.label}>Deciding rule</div>
        <p>
          <button type="button" className={styles.link} onClick={() => onOpenPolicy(result.decidedBy!.policy)}>
            {describePolicyRef(result.decidedBy.policy)}
          </button>
          , rule {result.decidedBy.rule.name ? `"${result.decidedBy.rule.name}"` : result.decidedBy.rule.index + 1}:{" "}
          {result.decidedBy.rule.text}
        </p>
      </>
    )}
    {!result.allowed && result.misses.length > 0 && (
      <>
        <div className={styles.label}>Why no rule allows it</div>
        <ul className={styles.reasons}>
          {result.misses.map((miss) => (
            <li key={miss}>{miss}</li>
          ))}
        </ul>
      </>
    )}
    {result.caveats.map((caveat) => (
      <p key={caveat} className={styles.muted}>
        <Icon material="info" small /> {caveat}
      </p>
    ))}
    {result.notEvaluated.length > 0 && (
      <>
        <div className={styles.label}>Not evaluated</div>
        <ul className={styles.reasons}>
          {result.notEvaluated.map((part) => (
            <li key={part}>{part}</li>
          ))}
        </ul>
      </>
    )}
  </div>
);

const VerdictView = ({ verdict, onOpenPolicy }: { verdict: Verdict; onOpenPolicy: (ref: PolicyRef) => void }) => (
  <div className={styles.verdict} data-testid="reachability-verdict">
    <div className={styles.verdictLine}>
      <Verdictbadge allowed={verdict.allowed} />
      <span>
        {describeEndpoint(verdict.source)} → {describeEndpoint(verdict.destination)} on{" "}
        {verdict.port.port === undefined
          ? `any ${verdict.port.protocol} port no rule restricts`
          : describePort(verdict.port)}
      </span>
    </div>
    <div className={styles.sides}>
      <DirectionView result={verdict.egress} endpoint={verdict.source} onOpenPolicy={onOpenPolicy} />
      <DirectionView result={verdict.ingress} endpoint={verdict.destination} onOpenPolicy={onOpenPolicy} />
    </div>
  </div>
);

/** The answer to "can A reach B": a verdict per port, each side's policies, and what it leaves out. */
export const AnswerView = ({ answer, notes, onOpenPolicy }: AnswerViewProps) => (
  <div className={styles.answer} data-testid="reachability-answer">
    {notes.map((note) => (
      <div key={note} className={cssNames(styles.notice, styles.warning)} data-testid="reachability-note">
        <Icon material="warning" small /> {note}
      </div>
    ))}
    {answer.verdicts.length > 1 && (
      <div className={styles.portSummary}>
        {answer.verdicts.map((verdict) => (
          <span key={describePort(verdict.port)}>
            <Verdictbadge allowed={verdict.allowed} /> {describePort(verdict.port)}
          </span>
        ))}
      </div>
    )}
    {answer.verdicts.map((verdict) => (
      <VerdictView key={describePort(verdict.port)} verdict={verdict} onOpenPolicy={onOpenPolicy} />
    ))}
    {answer.dns && (
      <p className={answer.dns.allowed ? styles.muted : styles.warningText} data-testid="reachability-dns">
        <Icon material={answer.dns.allowed ? "dns" : "warning"} small /> DNS: {describeEndpoint(answer.source)}{" "}
        {answer.dns.allowed ? "can" : "cannot"} reach the cluster DNS ({describeEndpoint(answer.dns.destination)}) on
        UDP 53
        {answer.dns.allowed
          ? "."
          : `: ${answer.dns.egress.allowed ? answer.dns.ingress.reason : answer.dns.egress.reason}`}
      </p>
    )}
  </div>
);
