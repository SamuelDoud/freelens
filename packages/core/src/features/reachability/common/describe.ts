/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeEndpoint, describePolicyRef, describePort } from "./model";

import type { DirectionResult, Verdict } from "./evaluate";

const describeDirection = (result: DirectionResult) => {
  const title = result.direction === "egress" ? "Egress of the source" : "Ingress of the destination";
  const lines = [`${title}: ${result.allowed ? "allowed" : "denied"}. ${result.reason}`];

  if (result.selectedBy.length) {
    lines.push(`  Selected by: ${result.selectedBy.map(describePolicyRef).join("; ")}.`);
  }

  if (result.decidedBy?.rule) lines.push(`  Deciding rule: ${result.decidedBy.rule.text}.`);

  if (!result.allowed && result.misses.length) {
    lines.push("  Why no rule allows it:", ...result.misses.map((miss) => `  - ${miss}`));
  }

  for (const caveat of result.caveats) lines.push(`  Note: ${caveat}`);
  for (const part of result.notEvaluated) lines.push(`  Not evaluated: ${part}`);

  return lines;
};

/** A verdict as the AI chat reads it: the answer first, then each side, then what it does not cover. */
export const describeVerdict = (verdict: Verdict) => [
  `${verdict.allowed ? "ALLOWED" : "DENIED"}: ${describeEndpoint(verdict.source)} → ${describeEndpoint(verdict.destination)} on ${describePort(verdict.port)}.`,
  ...describeDirection(verdict.egress),
  ...describeDirection(verdict.ingress),
];
