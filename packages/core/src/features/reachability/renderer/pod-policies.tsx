/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect } from "react";
import { DrawerTitle } from "../../../renderer/components/drawer";
import showDetailsInjectable from "../../../renderer/components/kube-detail-params/show-details.injectable";
import { policiesSelecting } from "../common/evaluate";
import { describePolicyRef, policyKey } from "../common/model";
import navigateToReachabilityInjectable from "../common/navigate-to-reachability.injectable";
import { podEndpointOf } from "../common/pods";
import styles from "./reachability.module.scss";
import reachabilitySourceInjectable from "./reachability-source.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ShowDetails } from "../../../renderer/components/kube-detail-params/show-details.injectable";
import type { CompiledPolicy, Direction } from "../common/compiled";
import type { NavigateToReachability } from "../common/navigate-to-reachability.injectable";
import type { PodObject } from "../common/pods";
import type { ReachabilitySource } from "./reachability-source.injectable";

interface Dependencies {
  readonly source: ReachabilitySource;
  readonly showDetails: ShowDetails;
  readonly navigateToReachability: NavigateToReachability;
}

const openWords: Record<Direction, string> = {
  ingress: "No policy restricts it: every pod and address can connect to it.",
  egress: "No policy restricts it: it can connect to every pod and address.",
};

const PolicyRules = ({
  policies,
  direction,
  onOpen,
}: {
  policies: readonly CompiledPolicy[];
  direction: Direction;
  onOpen: (policy: CompiledPolicy) => void;
}) => {
  if (policies.length === 0) return <p className={styles.muted}>{openWords[direction]}</p>;

  const isolating = policies.some((policy) => policy.isolates[direction] && !policy.skipped);
  const rules = policies.flatMap((policy) => policy.rules[direction].filter((rule) => rule.action === "allow"));

  return (
    <>
      <p className={styles.muted}>
        {isolating
          ? rules.length
            ? "Only what these rules allow gets through:"
            : "Every connection is denied: the policies that select it allow nothing."
          : "Its policies do not isolate it; their rules:"}
      </p>
      <ul className={styles.podPolicies}>
        {policies.map((policy) => (
          <li key={policyKey(policy.ref)}>
            <button type="button" className={styles.link} onClick={() => onOpen(policy)}>
              {describePolicyRef(policy.ref)}
            </button>
            {policy.skipped && <span className={styles.muted}> — not evaluated: {policy.skipped}</span>}
            <ul>
              {[...(policy.denyRules?.[direction] ?? []), ...policy.rules[direction]].map((rule) => (
                <li key={`${rule.action}-${rule.index}`}>
                  {rule.action === "allow" ? "" : `${rule.action}: `}
                  {rule.text}
                </li>
              ))}
              {policy.rules[direction].length === 0 && !policy.denyRules?.[direction]?.length && (
                <li className={styles.muted}>no rules</li>
              )}
            </ul>
          </li>
        ))}
      </ul>
    </>
  );
};

/** In a Pod's details while reachability is on: the policies that select it, who can reach it and what it can reach. */
const NonInjectedPodPolicies = observer(
  ({ object, source, showDetails, navigateToReachability }: Dependencies & { object: KubeObject }) => {
    useEffect(() => source.open(), [source]);

    const status = source.status.get();
    const pod = podEndpointOf(object as unknown as PodObject);
    const selecting = policiesSelecting(source.policies.get(), pod, source.context);
    const name = `${pod.namespace}/${pod.name}`;
    const open = (policy: CompiledPolicy) => {
      const selfLink = source.selfLinkOf(policy.ref);

      if (selfLink) showDetails(selfLink);
    };

    return (
      <div className={styles.podSection} data-testid="pod-reachability">
        <DrawerTitle>Network Policies</DrawerTitle>
        {status.loading ? (
          <p className={styles.muted}>Loading the policies…</p>
        ) : pod.hostNetwork ? (
          <p className={styles.muted}>It runs on its node's network, which NetworkPolicy does not apply to.</p>
        ) : (
          <>
            <div className={styles.label}>Who can reach it</div>
            <PolicyRules policies={selecting.ingress} direction="ingress" onOpen={open} />
            <div className={styles.label}>What it can reach</div>
            <PolicyRules policies={selecting.egress} direction="egress" onOpen={open} />
          </>
        )}
        {status.plugin && status.plugin.enforcement !== "enforces" && (
          <p className={styles.warningText}>
            <Icon material="warning" small /> {status.plugin.note}
          </p>
        )}
        <div className={styles.actions}>
          <Button
            plain
            label="Check to this pod"
            onClick={() => navigateToReachability({ to: name })}
            data-testid="pod-reachability-check-to"
          />
          <Button plain label="Check from this pod" onClick={() => navigateToReachability({ from: name })} />
        </div>
      </div>
    );
  },
);

export const PodPolicies = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedPodPolicies, {
  getProps: (di, props) => ({
    ...props,
    source: di.inject(reachabilitySourceInjectable),
    showDetails: di.inject(showDetailsInjectable),
    navigateToReachability: di.inject(navigateToReachabilityInjectable),
  }),
});
