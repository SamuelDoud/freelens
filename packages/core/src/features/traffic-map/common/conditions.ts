/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { Condition, ObjectMeta } from "./gateway-api";

export type GraphStatus = "ok" | "warning" | "error" | "unknown";

/** A line of explanation on a node or an edge: a condition the controller reports, or what Freelens found. */
export interface Note {
  readonly status: GraphStatus;
  readonly text: string;
}

const severity: Record<GraphStatus, number> = { ok: 0, unknown: 1, warning: 2, error: 3 };

export const worstStatus = (statuses: Iterable<GraphStatus>, fallback: GraphStatus = "ok"): GraphStatus => {
  let worst: GraphStatus | undefined;

  for (const status of statuses) {
    if (!worst || severity[status] > severity[worst]) worst = status;
  }

  return worst ?? fallback;
};

export const statusOrder = (status: GraphStatus) => severity[status];

// What the reasons of the Gateway API conditions mean, in a sentence each. The reasons that only
// say that all is well are left out: "Accepted: True" says enough.
const reasons: Record<string, string> = {
  InvalidParameters: "The parametersRef is invalid or names an object that does not exist.",
  Unsupported: "The controller does not support this class.",
  UnsupportedVersion: "The controller does not support the Gateway API version of the installed CRDs.",
  Pending: "The controller has not handled it yet.",
  Waiting: "No controller has taken it yet: check that the controller named by controllerName runs.",
  NotReconciled: "The controller has not handled it yet.",
  UnsupportedAddress: "An address it asks for is of a type the controller does not support.",
  ListenersNotValid: "One of its listeners or more is invalid; see the listeners.",
  Invalid: "It is invalid, so the controller set nothing up.",
  AddressNotAssigned: "No address could be assigned yet.",
  AddressNotUsable: "An address it asks for cannot be used.",
  NoResources: "The controller lacks the resources, such as load balancers, to set it up.",
  PortUnavailable: "The port is taken or not allowed.",
  UnsupportedProtocol: "The protocol is not supported by the controller.",
  UnsupportedValue: "A value is not supported by the controller.",
  HostnameConflict: "Another listener on the same port has the same hostname.",
  ProtocolConflict: "Another listener on the same port uses a protocol that cannot share it.",
  InvalidCertificateRef: "A TLS certificate it names does not exist or is not a valid certificate Secret.",
  InvalidRouteKinds: "It allows a route kind the controller does not support.",
  RefNotPermitted: "It refers to an object in another namespace, and no ReferenceGrant there allows that.",
  NotAllowedByListeners: "The listener does not take routes of this kind, or from this namespace (allowedRoutes).",
  NoMatchingListenerHostname: "None of the route's hostnames is one the listener takes.",
  NoMatchingParent: "The Gateway has no listener of the name (sectionName) or port the route asks for.",
  InvalidKind: "A backend is of a kind the controller does not support.",
  BackendNotFound: "A backend does not exist.",
  PartiallyInvalid: "Some rules are invalid and were dropped; the others work.",
};

// Conditions where True is the trouble.
const negativeTypes = new Set(["Conflicted"]);

const pendingReasons = new Set(["Pending", "Waiting", "NotReconciled"]);

export const conditionStatus = (condition: Condition): GraphStatus => {
  if (condition.status === "Unknown") return "unknown";

  const good = negativeTypes.has(condition.type) ? condition.status === "False" : condition.status === "True";

  if (good) return "ok";

  return condition.reason && pendingReasons.has(condition.reason) ? "warning" : "error";
};

/** A condition as a note: its type, status and reason, what the reason means, and the controller's message. */
export const explainCondition = (condition: Condition, meta?: ObjectMeta): Note => {
  const status = conditionStatus(condition);
  const head = `${condition.type}: ${condition.status}${condition.reason ? ` (${condition.reason})` : ""}.`;
  const meaning = status !== "ok" && condition.reason ? reasons[condition.reason] : undefined;
  const message = condition.message && condition.message !== condition.reason ? condition.message : undefined;
  const stale =
    meta?.generation !== undefined &&
    condition.observedGeneration !== undefined &&
    condition.observedGeneration < meta.generation
      ? "Reported for an older version of the object: the controller has not caught up."
      : undefined;

  return {
    status: stale && status === "ok" ? "warning" : status,
    text: [head, meaning, message, stale].filter(Boolean).join(" "),
  };
};

export const explainConditions = (
  conditions: readonly Condition[] | undefined,
  meta?: ObjectMeta,
  types?: readonly string[],
) =>
  (conditions ?? [])
    .filter((condition) => !types || types.includes(condition.type))
    .map((condition) => explainCondition(condition, meta));

export const explainReason = (reason: string) => reasons[reason];
