/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { compileAdminNetworkPolicy, compileBaselineAdminNetworkPolicy } from "./admin";
import { compileCalicoGlobalNetworkPolicy, compileCalicoNetworkPolicy } from "./calico";
import { compileCiliumClusterwideNetworkPolicy, compileCiliumNetworkPolicy } from "./cilium";
import { sidesOf } from "./compiled";
import { compileNetworkPolicy } from "./kubernetes";
import { describePolicyRef } from "./model";

import type { CompiledPolicy, CompiledRule, Connection, Direction, EvaluationContext, RuleAction } from "./compiled";
import type { Endpoint, PodEndpoint, PolicyObjects, PolicyRef, PortQuery } from "./model";

/** The policies, compiled once and indexed by namespace, ready to answer many questions. */
export interface PolicySet {
  readonly policies: readonly CompiledPolicy[];
  /** The policies that may select a pod of a namespace: its own and the cluster-wide ones. */
  candidatesFor(namespace: string): readonly CompiledPolicy[];
  /** The policies that select a pod, remembered for the same endpoint object. */
  selecting(endpoint: PodEndpoint, context: EvaluationContext): readonly CompiledPolicy[];
}

export const compilePolicies = (objects: PolicyObjects): PolicySet => {
  const policies: CompiledPolicy[] = [
    ...objects.networkPolicies.map(compileNetworkPolicy),
    ...(objects.adminNetworkPolicies ?? []).map(compileAdminNetworkPolicy),
    ...(objects.baselineAdminNetworkPolicies ?? []).map(compileBaselineAdminNetworkPolicy),
    ...(objects.ciliumNetworkPolicies ?? []).flatMap(compileCiliumNetworkPolicy),
    ...(objects.ciliumClusterwideNetworkPolicies ?? []).flatMap(compileCiliumClusterwideNetworkPolicy),
    ...(objects.calicoNetworkPolicies ?? []).map(compileCalicoNetworkPolicy),
    ...(objects.calicoGlobalNetworkPolicies ?? []).map(compileCalicoGlobalNetworkPolicy),
  ];
  const byNamespace = new Map<string, CompiledPolicy[]>();
  const clusterWide: CompiledPolicy[] = [];

  for (const policy of policies) {
    if (policy.namespace === undefined) clusterWide.push(policy);
    else byNamespace.set(policy.namespace, [...(byNamespace.get(policy.namespace) ?? []), policy]);
  }

  const candidates = new Map<string, readonly CompiledPolicy[]>();
  const selected = new WeakMap<PodEndpoint, readonly CompiledPolicy[]>();
  const candidatesFor = (namespace: string) => {
    let found = candidates.get(namespace);

    if (!found) {
      found = [...(byNamespace.get(namespace) ?? []), ...clusterWide];
      candidates.set(namespace, found);
    }

    return found;
  };

  return {
    policies,
    candidatesFor,
    selecting: (endpoint, context) => {
      let found = selected.get(endpoint);

      if (!found) {
        found = candidatesFor(endpoint.namespace).filter((policy) => policy.selects(endpoint, context));
        selected.set(endpoint, found);
      }

      return found;
    },
  };
};

export interface DecidingRule {
  readonly policy: PolicyRef;
  readonly rule?: {
    readonly index: number;
    readonly name?: string;
    readonly text: string;
    readonly action: RuleAction;
  };
}

export interface DirectionResult {
  readonly direction: Direction;
  /** Whether policies apply on this side at all: not to an address outside the pods, or a pod on the host's network. */
  readonly applies: boolean;
  readonly allowed: boolean;
  /** The policies that select the pod on this side and have rules or isolation for this direction. */
  readonly selectedBy: readonly PolicyRef[];
  /** The rule that decided, or the policies whose isolation denied it. */
  readonly decidedBy?: DecidingRule;
  readonly reason: string;
  /** Why the selecting policies' rules did not match, closest first. */
  readonly misses: readonly string[];
  /** What could change the answer that the evaluator does not model. */
  readonly notEvaluated: readonly string[];
  /** What still applies after the deciding rule allowed, such as Cilium's layer 7 rules. */
  readonly caveats: readonly string[];
}

export interface Verdict {
  readonly source: Endpoint;
  readonly destination: Endpoint;
  readonly port: PortQuery;
  readonly allowed: boolean;
  readonly egress: DirectionResult;
  readonly ingress: DirectionResult;
}

const maxMisses = 8;

const byOrder = (left: CompiledPolicy, right: CompiledPolicy) =>
  left.order - right.order || policyName(left).localeCompare(policyName(right));

const policyName = (policy: CompiledPolicy) => `${policy.ref.namespace ?? ""}/${policy.ref.name}`;

const ruleOf = (rule: CompiledRule) => ({
  index: rule.index,
  ...(rule.name ? { name: rule.name } : {}),
  text: rule.text,
  action: rule.action,
});

const directionWords: Record<Direction, { side: string; way: string }> = {
  ingress: { side: "destination", way: "ingress" },
  egress: { side: "source", way: "egress" },
};

const ruleLabel = (policy: CompiledPolicy, rule: CompiledRule, direction: Direction) =>
  `${describePolicyRef(policy.ref)}, ${direction} rule ${rule.name ? `"${rule.name}"` : rule.index + 1}`;

/** Whether the policies on one side of a connection let it through, and why. */
export const evaluateDirection = (
  set: PolicySet,
  connection: Connection,
  direction: Direction,
  context: EvaluationContext,
): DirectionResult => {
  const { subject } = sidesOf(connection, direction);
  const words = directionWords[direction];
  const empty = { selectedBy: [], misses: [], notEvaluated: [], caveats: [] };

  if (subject.type !== "pod") {
    return {
      direction,
      applies: false,
      allowed: true,
      reason: `The ${words.side} is not a pod: no policy of the cluster applies to its ${words.way}.`,
      ...empty,
    };
  }

  if (subject.hostNetwork) {
    return {
      direction,
      applies: false,
      allowed: true,
      reason: `The ${words.side} runs on its node's network, which NetworkPolicy does not apply to.`,
      ...empty,
    };
  }

  const selecting: CompiledPolicy[] = [];
  const notEvaluated: string[] = [];

  for (const policy of set.selecting(subject, context)) {
    if (!policy.affects[direction]) continue;

    if (policy.skipped) {
      notEvaluated.push(`${describePolicyRef(policy.ref)} may apply and is not evaluated: ${policy.skipped}.`);
      continue;
    }

    selecting.push(policy);

    for (const part of policy.unevaluated)
      notEvaluated.push(`${describePolicyRef(policy.ref)} has ${part}, which is not evaluated.`);
  }

  const selectedBy = selecting.map(({ ref }) => ref);
  const misses: { text: string; rank: number }[] = [];
  const caveats: string[] = [];
  const result = (allowed: boolean, reason: string, decidedBy?: DecidingRule): DirectionResult => ({
    direction,
    applies: true,
    allowed,
    selectedBy,
    ...(decidedBy ? { decidedBy } : {}),
    reason,
    misses: misses
      .sort((left, right) => left.rank - right.rank)
      .slice(0, maxMisses)
      .map(({ text }) => text),
    notEvaluated,
    caveats,
  });

  // A rule that matches, in the order of a tier: undefined when none does.
  const firstMatch = (
    policies: readonly CompiledPolicy[],
    pick: (policy: CompiledPolicy) => readonly CompiledRule[],
  ) => {
    for (const policy of policies) {
      for (const rule of pick(policy)) {
        const match = rule.match(connection, context);

        if (match.unevaluated) {
          notEvaluated.push(`${ruleLabel(policy, rule, direction)} has ${match.unevaluated}, which is not evaluated.`);
        }

        if (match.matched) {
          if (match.caveat) caveats.push(`${ruleLabel(policy, rule, direction)}: ${match.caveat}.`);
          if (match.why) caveats.push(`${ruleLabel(policy, rule, direction)}: ${match.why}.`);
          if (rule.action === "log") continue;

          return { policy, rule };
        }

        if (match.why && rule.action === "allow") {
          misses.push({
            text: `${ruleLabel(policy, rule, direction)} (${rule.text}) does not match: ${match.why}.`,
            rank: match.miss === "port" ? 0 : 1,
          });
        }
      }
    }

    return undefined;
  };

  const decided = (policy: CompiledPolicy, rule: CompiledRule, allowed: boolean, tierWords: string) =>
    result(allowed, `${ruleLabel(policy, rule, direction)} ${allowed ? "allows" : "denies"} it${tierWords}.`, {
      policy: policy.ref,
      rule: ruleOf(rule),
    });

  // AdminNetworkPolicies, by priority: the first rule that matches decides, unless it passes.
  const admin = selecting.filter(({ tier }) => tier === "admin").sort(byOrder);
  const adminMatch = firstMatch(admin, (policy) => policy.rules[direction]);
  let passed = false;

  if (adminMatch) {
    if (adminMatch.rule.action !== "pass") {
      return decided(
        adminMatch.policy,
        adminMatch.rule,
        adminMatch.rule.action === "allow",
        ", ahead of every NetworkPolicy",
      );
    }

    passed = true;
  }

  // The namespaces' policies. Cilium's deny rules come first; then the rules in Calico's order,
  // where a Kubernetes NetworkPolicy sits at 1000 and allows only, so that without Calico their
  // union decides.
  const tier = selecting.filter((policy) => policy.tier === "policy");
  const denied = firstMatch(tier, (policy) => policy.denyRules?.[direction] ?? []);

  if (denied) return decided(denied.policy, denied.rule, false, ", and a deny rule wins over every allow rule");

  const ordered = [...tier].sort(byOrder);
  const tierMatch = firstMatch(ordered, (policy) => policy.rules[direction]);
  let passedTier = false;

  if (tierMatch) {
    if (tierMatch.rule.action !== "pass")
      return decided(tierMatch.policy, tierMatch.rule, tierMatch.rule.action === "allow", "");

    passedTier = true;
  }

  const isolating = tier.filter((policy) => policy.isolates[direction]);

  if (!passedTier && isolating.length) {
    const names = isolating.map(({ ref }) => describePolicyRef(ref));

    return result(
      false,
      `Denied by default: ${names.length === 1 ? names[0] : `${names.length} policies`} ${names.length === 1 ? "selects" : "select"} the ${words.side} for ${words.way}, and no rule of ${names.length === 1 ? "it" : "theirs"} allows this connection.`,
      { policy: isolating[0].ref },
    );
  }

  const baseline = selecting.filter((policy) => policy.tier === "baseline");
  const baselineMatch = firstMatch(baseline, (policy) => policy.rules[direction]);

  if (baselineMatch && baselineMatch.rule.action !== "pass") {
    return decided(
      baselineMatch.policy,
      baselineMatch.rule,
      baselineMatch.rule.action === "allow",
      ", as no NetworkPolicy selects the pod",
    );
  }

  return result(
    true,
    passed || passedTier
      ? `Allowed: a rule passed it on, and nothing after it decides.`
      : selecting.length
        ? `Allowed: the policies that select the ${words.side} do not isolate it for ${words.way}.`
        : `Allowed: no policy selects the ${words.side} for ${words.way}, so it is not isolated.`,
  );
};

/** Whether a connection is allowed: by the source's egress policies and by the destination's ingress policies. */
export const evaluateConnection = (set: PolicySet, connection: Connection, context: EvaluationContext): Verdict => {
  const egress = evaluateDirection(set, connection, "egress", context);
  const ingress = evaluateDirection(set, connection, "ingress", context);

  return { ...connection, allowed: egress.allowed && ingress.allowed, egress, ingress };
};

/** The policies that select a pod, for each direction, with the ones not evaluated named apart. */
export const policiesSelecting = (set: PolicySet, pod: PodEndpoint, context: EvaluationContext) => {
  const selecting = set.selecting(pod, context);

  return {
    ingress: selecting.filter((policy) => policy.affects.ingress),
    egress: selecting.filter((policy) => policy.affects.egress),
  };
};
