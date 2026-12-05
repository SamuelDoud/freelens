/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { matchesSelector } from "../../cluster-checks/common/label-selector";
import { conditionOf, createdAt, gatewayApiGroup, namespacedName } from "./gateway-api";
import { displayHostname, routeHostnamesOn } from "./hostnames";
import { matchesOf, matchKey } from "./matching";

import type { LabelSelector } from "../../cluster-checks/common/label-selector";
import type {
  BackendRef,
  Condition,
  GatewayObject,
  Listener,
  ParentReference,
  ReferenceGrantObject,
  RouteKind,
  RouteObject,
  TrafficInputs,
} from "./gateway-api";

// Which route attaches to which listener, and which backend it may send to, worked out from the
// objects by the rules of the specification. The controller's own status says what it did; this
// says why, and fills in for a cluster whose controller reports nothing.

const hostnameKinds = new Set<RouteKind>(["HTTPRoute", "GRPCRoute", "TLSRoute"]);

// The route kinds a listener takes when its allowedRoutes names none, by protocol.
const kindsByProtocol: Record<string, readonly RouteKind[]> = {
  HTTP: ["HTTPRoute", "GRPCRoute"],
  HTTPS: ["HTTPRoute", "GRPCRoute"],
  TLS: ["TLSRoute", "TCPRoute"],
  TCP: ["TCPRoute"],
  UDP: ["UDPRoute"],
};

export interface Attachment {
  readonly route: RouteObject;
  readonly parentRef: ParentReference;
  /** "namespace/name" of the Gateway the reference names. */
  readonly gatewayKey: string;
  /** Undefined when the Gateway does not exist, or the reference is to another kind of parent. */
  readonly gateway?: GatewayObject;
  /** Undefined when the route was refused before a listener was chosen. */
  readonly listener?: Listener;
  /** The hostnames the route serves on the listener; "" stands for any host. */
  readonly hostnames: readonly string[];
  /** Whether the rules of the specification attach the route. */
  readonly attaches: boolean;
  readonly reason?: string;
  readonly message?: string;
  /** The Accepted condition the controller reports for this reference, if any. */
  readonly reported?: Condition;
  /** The ResolvedRefs condition the controller reports for this reference, if any. */
  readonly resolvedRefs?: Condition;
}

/** Whether the route serves traffic through this attachment: as the controller says, or as the rules say when it says nothing. */
export const isAttached = (attachment: Attachment) =>
  attachment.reported ? attachment.reported.status === "True" : attachment.attaches;

export const isGatewayParent = (ref: ParentReference) =>
  (ref.group ?? gatewayApiGroup) === gatewayApiGroup && (ref.kind ?? "Gateway") === "Gateway";

const sameParent = (left: ParentReference, right: ParentReference, routeNamespace: string) =>
  (left.group ?? gatewayApiGroup) === (right.group ?? gatewayApiGroup) &&
  (left.kind ?? "Gateway") === (right.kind ?? "Gateway") &&
  (left.namespace ?? routeNamespace) === (right.namespace ?? routeNamespace) &&
  left.name === right.name &&
  (left.sectionName ?? "") === (right.sectionName ?? "") &&
  (left.port ?? 0) === (right.port ?? 0);

/** The conditions every controller reports for one parent reference of a route. */
export const reportedParentConditions = (route: RouteObject, ref: ParentReference) => {
  const namespace = route.metadata.namespace ?? "";
  const parents = (route.status?.parents ?? []).filter((parent) => sameParent(parent.parentRef, ref, namespace));

  return parents.flatMap((parent) => parent.conditions ?? []);
};

export const routeKindsOf = (listener: Listener): readonly { group: string; kind: string }[] | undefined =>
  listener.allowedRoutes?.kinds?.length
    ? listener.allowedRoutes.kinds.map(({ group, kind }) => ({ group: group ?? gatewayApiGroup, kind }))
    : kindsByProtocol[listener.protocol]?.map((kind) => ({ group: gatewayApiGroup, kind }));

export interface TopologyIndex {
  readonly gateways: ReadonlyMap<string, GatewayObject>;
  readonly namespaceLabels?: ReadonlyMap<string, Readonly<Record<string, string>>>;
  readonly referenceGrants: readonly ReferenceGrantObject[];
}

export const indexTopology = (inputs: TrafficInputs): TopologyIndex => ({
  gateways: new Map(
    inputs.gateways.map((gateway) => [namespacedName(gateway.metadata.namespace, gateway.metadata.name), gateway]),
  ),
  namespaceLabels: inputs.namespaces
    ? new Map(inputs.namespaces.map((namespace) => [namespace.metadata.name, namespace.metadata.labels ?? {}]))
    : undefined,
  referenceGrants: inputs.referenceGrants,
});

type Refusal = { reason: string; message: string } | { unknown: string };

/** Why a listener does not take a route, or undefined when it does. */
const refusalOf = (
  index: TopologyIndex,
  gateway: GatewayObject,
  listener: Listener,
  route: RouteObject,
): Refusal | undefined => {
  const kinds = routeKindsOf(listener);

  if (kinds && !kinds.some(({ group, kind }) => group === gatewayApiGroup && kind === route.kind)) {
    return {
      reason: "NotAllowedByListeners",
      message: `Listener ${listener.name} (${listener.protocol}) takes ${kinds.map(({ kind }) => kind).join(", ") || "no routes"}, not ${route.kind}.`,
    };
  }

  const from = listener.allowedRoutes?.namespaces?.from ?? "Same";
  const routeNamespace = route.metadata.namespace ?? "";

  if (from === "None") {
    return { reason: "NotAllowedByListeners", message: `Listener ${listener.name} takes routes from no namespace.` };
  }

  if (from === "Same" && routeNamespace !== gateway.metadata.namespace) {
    return {
      reason: "NotAllowedByListeners",
      message: `Listener ${listener.name} takes routes of its own namespace ${gateway.metadata.namespace} only, and the route is in ${routeNamespace}.`,
    };
  }

  if (from === "Selector") {
    const labels = index.namespaceLabels?.get(routeNamespace);

    if (!labels) {
      return {
        unknown: `Listener ${listener.name} selects namespaces by label, and the labels of ${routeNamespace} are not loaded.`,
      };
    }

    if (!matchesSelector((listener.allowedRoutes?.namespaces?.selector ?? {}) as LabelSelector, labels)) {
      return {
        reason: "NotAllowedByListeners",
        message: `Listener ${listener.name} selects namespaces by label, and ${routeNamespace} does not match.`,
      };
    }
  }

  if (hostnameKinds.has(route.kind) && routeHostnamesOn(listener.hostname, route.spec?.hostnames).length === 0) {
    return {
      reason: "NoMatchingListenerHostname",
      message: `Listener ${listener.name} takes ${displayHostname(listener.hostname)}, and the route's hostnames are ${route.spec?.hostnames?.join(", ")}.`,
    };
  }

  return undefined;
};

/** Every parent reference of every route, resolved to the listeners it attaches to or the reason it does not. */
export const resolveAttachments = (inputs: TrafficInputs, index: TopologyIndex = indexTopology(inputs)): Attachment[] =>
  inputs.routes.flatMap((route) =>
    (route.spec?.parentRefs ?? []).flatMap((parentRef): Attachment[] => {
      const routeNamespace = route.metadata.namespace ?? "";
      const gatewayKey = namespacedName(parentRef.namespace ?? routeNamespace, parentRef.name);
      const conditions = reportedParentConditions(route, parentRef);
      const reported = conditionOf(conditions, "Accepted");
      const resolvedRefs = conditionOf(conditions, "ResolvedRefs");
      const base = { route, parentRef, gatewayKey, hostnames: [], reported, resolvedRefs };

      if (!isGatewayParent(parentRef)) {
        return [
          {
            ...base,
            attaches: false,
            reason: "OtherParent",
            message: `The parent is a ${parentRef.kind}, which the traffic map does not show.`,
          },
        ];
      }

      const gateway = index.gateways.get(gatewayKey);

      if (!gateway) {
        return [{ ...base, attaches: false, reason: "GatewayNotFound", message: `There is no Gateway ${gatewayKey}.` }];
      }

      const listeners = (gateway.spec?.listeners ?? []).filter(
        (listener) =>
          (parentRef.sectionName === undefined || listener.name === parentRef.sectionName) &&
          (parentRef.port === undefined || listener.port === parentRef.port),
      );

      if (listeners.length === 0) {
        const wanted = [
          parentRef.sectionName !== undefined && `named ${parentRef.sectionName}`,
          parentRef.port !== undefined && `on port ${parentRef.port}`,
        ]
          .filter(Boolean)
          .join(" ");

        return [
          {
            ...base,
            gateway,
            attaches: false,
            reason: "NoMatchingParent",
            message: `Gateway ${gatewayKey} has no listener ${wanted}.`,
          },
        ];
      }

      const resolved = listeners.map((listener) => ({ listener, refusal: refusalOf(index, gateway, listener, route) }));
      const targeted = parentRef.sectionName !== undefined || parentRef.port !== undefined;
      const accepting = resolved.filter(({ refusal }) => !refusal || "unknown" in refusal);
      const toAttachment = ({ listener, refusal }: (typeof resolved)[number]): Attachment => ({
        ...base,
        gateway,
        listener,
        hostnames: routeHostnamesOn(listener.hostname, route.spec?.hostnames),
        attaches: !refusal || "unknown" in refusal,
        ...(refusal && "reason" in refusal ? refusal : {}),
        ...(refusal && "unknown" in refusal ? { reason: "Unknown", message: refusal.unknown } : {}),
      });

      // A reference to the whole Gateway attaches to every listener that takes the route, and
      // is refused only when none does: the listeners that do not take it are no news then.
      if (targeted || accepting.length === 0) {
        if (!targeted && resolved.length > 1) {
          const refusals = resolved.flatMap(({ refusal }) => (refusal && "reason" in refusal ? [refusal] : []));

          return [
            {
              ...base,
              gateway,
              attaches: false,
              reason: refusals[0]?.reason ?? "NotAllowedByListeners",
              message: `No listener of Gateway ${gatewayKey} takes the route. ${refusals.map(({ message }) => message).join(" ")}`,
            },
          ];
        }

        return resolved.map(toAttachment);
      }

      return accepting.map(toAttachment);
    }),
  );

/** The ReferenceGrant in the target's namespace that lets an object of a kind in another namespace refer to it. */
export const findReferenceGrant = (
  grants: readonly ReferenceGrantObject[],
  from: { group: string; kind: string; namespace: string },
  to: { group: string; kind: string; namespace: string; name: string },
) =>
  grants.find(
    (grant) =>
      grant.metadata.namespace === to.namespace &&
      (grant.spec?.from ?? []).some(
        (entry) => (entry.group ?? "") === from.group && entry.kind === from.kind && entry.namespace === from.namespace,
      ) &&
      (grant.spec?.to ?? []).some(
        (entry) =>
          (entry.group ?? "") === to.group && entry.kind === to.kind && (!entry.name || entry.name === to.name),
      ),
  );

export interface BackendUse {
  readonly ruleIndex: number;
  readonly ref: BackendRef;
  readonly group: string;
  readonly kind: string;
  readonly namespace: string;
  /** The grant that allows a reference into another namespace. */
  readonly grant?: ReferenceGrantObject;
  /** Set when the reference crosses namespaces and no ReferenceGrant allows it. */
  readonly notPermitted?: string;
}

/** The backends of a route, rule by rule, with whether a reference into another namespace is allowed. */
export const backendsOf = (route: RouteObject, grants: readonly ReferenceGrantObject[]): BackendUse[] =>
  (route.spec?.rules ?? []).flatMap((rule, ruleIndex) =>
    (rule.backendRefs ?? []).map((ref) => {
      const routeNamespace = route.metadata.namespace ?? "";
      const namespace = ref.namespace ?? routeNamespace;
      const group = ref.group ?? "";
      const kind = ref.kind ?? "Service";

      if (namespace === routeNamespace) {
        return { ruleIndex, ref, group, kind, namespace };
      }

      const grant = findReferenceGrant(
        grants,
        { group: gatewayApiGroup, kind: route.kind, namespace: routeNamespace },
        { group, kind, namespace, name: ref.name },
      );

      return grant
        ? { ruleIndex, ref, group, kind, namespace, grant }
        : {
            ruleIndex,
            ref,
            group,
            kind,
            namespace,
            notPermitted: `No ReferenceGrant in ${namespace} lets ${route.kind}s of ${routeNamespace} send to ${kind} ${ref.name}.`,
          };
    }),
  );

const transport = (protocol: string) => (protocol === "UDP" ? "UDP" : "TCP");

// Listeners of these groups can share a port; across groups they conflict.
const protocolFamily = (protocol: string) =>
  protocol === "HTTP" ? "HTTP" : protocol === "HTTPS" || protocol === "TLS" ? "TLS" : protocol;

/** The listeners of a Gateway that conflict with another listener on the same port, with why. */
export const listenerConflicts = (gateway: GatewayObject): Map<string, { reason: string; message: string }> => {
  const conflicts = new Map<string, { reason: string; message: string }>();
  const listeners = gateway.spec?.listeners ?? [];

  listeners.forEach((listener, position) => {
    for (const other of listeners.slice(0, position)) {
      if (other.port !== listener.port || transport(other.protocol) !== transport(listener.protocol)) continue;

      if (protocolFamily(other.protocol) !== protocolFamily(listener.protocol)) {
        for (const [one, two] of [
          [listener, other],
          [other, listener],
        ]) {
          conflicts.set(one.name, {
            reason: "ProtocolConflict",
            message: `Port ${one.port} has listeners of protocols ${one.protocol} (${one.name}) and ${two.protocol} (${two.name}).`,
          });
        }
      } else if ((other.hostname ?? "") === (listener.hostname ?? "")) {
        for (const [one, two] of [
          [listener, other],
          [other, listener],
        ]) {
          conflicts.set(one.name, {
            reason: "HostnameConflict",
            message: `Listeners ${one.name} and ${two.name} both take ${displayHostname(one.hostname)} on port ${one.port}.`,
          });
        }
      }
    }
  });

  return conflicts;
};

/** The TLS certificates a Gateway's listener names in another namespace without a ReferenceGrant allowing it. */
export const unpermittedCertificates = (
  gateway: GatewayObject,
  listener: Listener,
  grants: readonly ReferenceGrantObject[],
) =>
  (listener.tls?.certificateRefs ?? [])
    .filter((ref) => ref.namespace && ref.namespace !== gateway.metadata.namespace)
    .filter(
      (ref) =>
        !findReferenceGrant(
          grants,
          { group: gatewayApiGroup, kind: "Gateway", namespace: gateway.metadata.namespace ?? "" },
          { group: ref.group ?? "", kind: ref.kind ?? "Secret", namespace: ref.namespace ?? "", name: ref.name },
        ),
    )
    .map((ref) => `${ref.namespace}/${ref.name}`);

export interface ShadowedRule {
  readonly route: RouteObject;
  readonly ruleIndex: number;
  readonly by: RouteObject;
  readonly byRuleIndex: number;
  readonly hostname: string;
  readonly match: string;
}

const routeOrder = (left: RouteObject, right: RouteObject) =>
  createdAt(left.metadata) - createdAt(right.metadata) ||
  namespacedName(left.metadata.namespace, left.metadata.name).localeCompare(
    namespacedName(right.metadata.namespace, right.metadata.name),
  );

/**
 * The rules that never get a request because a rule of another route on the same listener
 * selects the same requests for the same hostname and takes precedence: an older route, or the
 * first in alphabetical order.
 */
export const shadowedRules = (attachments: readonly Attachment[]): ShadowedRule[] => {
  const owners = new Map<string, { route: RouteObject; ruleIndex: number }>();
  const shadowed: ShadowedRule[] = [];
  const attached = attachments
    .filter(
      (attachment) =>
        attachment.listener &&
        isAttached(attachment) &&
        attachment.route.kind !== "TCPRoute" &&
        attachment.route.kind !== "UDPRoute",
    )
    .sort((left, right) => routeOrder(left.route, right.route));

  for (const { route, gatewayKey, listener, hostnames } of attached) {
    (route.spec?.rules ?? []).forEach((rule, ruleIndex) => {
      for (const match of matchesOf(rule)) {
        const selects = route.kind === "TLSRoute" ? "all" : matchKey(route.kind, match);

        for (const hostname of hostnames) {
          const key = `${gatewayKey}\n${listener?.name}\n${route.kind === "GRPCRoute" ? "grpc" : route.kind}\n${hostname}\n${selects}`;
          const owner = owners.get(key);

          if (!owner) {
            owners.set(key, { route, ruleIndex });
          } else if (owner.route !== route) {
            shadowed.push({
              route,
              ruleIndex,
              by: owner.route,
              byRuleIndex: owner.ruleIndex,
              hostname,
              match: selects,
            });
          }
        }
      }
    });
  }

  return shadowed;
};
