/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import {
  analyze,
  analyzeService,
  conditionGraceMs,
  failingCondition,
  missingPortNames,
  pendingAfterMs,
  routeProblems,
} from "../../../load-balancers/common/analyze";
import { gceBackends, ingressBackendServices } from "../../../load-balancers/common/cloud-refs";
import { failingGatesOf, hasLbGates } from "../../../load-balancers/common/endpoints";
import { poolUsages } from "../../../load-balancers/common/metallb";
import {
  ageMs,
  formatDuration,
  isLoadBalancerService,
  keyOf,
  plural,
  statusAddresses,
} from "../../../load-balancers/common/objects";
import { conditionStatus, explainCondition } from "../../../traffic-map/common/conditions";
import { routeKinds } from "../../../traffic-map/common/gateway-api";
import { isLoaded } from "../finding";
import { fromMatchLabels, matchesSelector } from "../label-selector";
import { byLabel, byNamespace, labelKey } from "./shared";

import type { KubeObject } from "@freelensapp/kube-object";

import type { SweepItem } from "../../../load-balancers/common/cloud";
import type { LbContext } from "../../../load-balancers/common/context";
import type { K8sObject } from "../../../load-balancers/common/objects";
import type { Condition } from "../../../traffic-map/common/gateway-api";
import type { ResourceRef } from "../custom/custom-check";
import type { CheckDefinition, CheckInputs } from "../finding";

const gatewayGroup = "gateway.networking.k8s.io";

const refs = {
  pools: { kind: "IPAddressPool", apiVersion: "metallb.io/v1beta1" },
  l2Statuses: { kind: "ServiceL2Status", apiVersion: "metallb.io/v1beta1" },
  targetGroupBindings: { kind: "TargetGroupBinding", apiVersion: "elbv2.k8s.aws/v1beta1" },
  gateways: { kind: "Gateway", apiVersion: `${gatewayGroup}/v1` },
  routes: routeKinds.map((kind) => ({ kind, apiVersion: `${gatewayGroup}/v1` })),
} satisfies Record<string, ResourceRef | ResourceRef[]>;

const k8s = (objects: readonly KubeObject[]) => objects as unknown as readonly K8sObject[];
const kube = (object: K8sObject) => object as unknown as KubeObject;

/** A list of a kind the user may not read comes back empty: an empty list is no evidence of absence. */
const nonEmpty = (objects: readonly KubeObject[] | undefined) => (objects?.length ? k8s(objects) : undefined);

const contexts = new WeakMap<CheckInputs, LbContext>();

/** What the load-balancer analysis knows from the checks' lists, shared by every check of one run. */
export const lbContextOf = (inputs: CheckInputs): LbContext => {
  const known = contexts.get(inputs);

  if (known) return known;

  const podsLoaded = isLoaded(inputs, "pods");
  const objectsOf = (ref: ResourceRef) => inputs.objectsOf?.(ref);
  const lb = inputs.loadBalancers;
  const context: LbContext = {
    // Read when an analysis needs it, so that a run reuses the result of a check that did not.
    get now() {
      return inputs.now;
    },
    // The pods too, when an analysis needs them, which only a load balancer does: indexing every pod
    // by label is most of what a run of these checks costs, and is the same on every run.
    get systemPods() {
      return podsLoaded ? k8s(byNamespace(inputs.pods).get("kube-system") ?? []) : undefined;
    },
    served: lb?.served ?? (() => false),
    ...(lb?.cloud ? { cloud: lb.cloud } : {}),
    ...(isLoaded(inputs, "services") ? { services: k8s(inputs.services) } : {}),
    ...(isLoaded(inputs, "nodes") && inputs.nodes.length ? { nodes: k8s(inputs.nodes) } : {}),
    ...(isLoaded(inputs, "ingressClasses") ? { ingressClasses: k8s(inputs.ingressClasses) } : {}),
    ...(podsLoaded
      ? {
          podsOf: (service: K8sObject) => {
            const selector = (service.spec?.selector ?? {}) as Record<string, string>;
            const first = Object.entries(selector)[0];

            if (!first) return [];

            return k8s(
              (byLabel(inputs.pods).get(labelKey(service.metadata.namespace, first[0], first[1])) ?? []).filter((pod) =>
                matchesSelector(fromMatchLabels(selector), pod.metadata.labels),
              ),
            );
          },
        }
      : {}),
    ...(nonEmpty(objectsOf(refs.pools)) ? { metallbPools: nonEmpty(objectsOf(refs.pools)) } : {}),
    ...(nonEmpty(objectsOf(refs.l2Statuses)) ? { l2Statuses: nonEmpty(objectsOf(refs.l2Statuses)) } : {}),
    ...(lb?.cloud === "aws" ? { targetGroupBindings: k8s(objectsOf(refs.targetGroupBindings) ?? []) } : {}),
    routes: k8s(refs.routes.flatMap((ref) => objectsOf(ref) ?? [])),
  };

  contexts.set(inputs, context);

  return context;
};

const lbServices = (inputs: CheckInputs) =>
  inputs.services.filter((service) => isLoadBalancerService(service as never));

const gatewaysOf = (inputs: CheckInputs) => k8s(inputs.objectsOf?.(refs.gateways) ?? []);

export const loadBalancerChecks: CheckDefinition[] = [
  {
    id: "lb-pending",
    title: "Load balancer has no address",
    severity: "warning",
    remedy:
      "A Service of type LoadBalancer has had no address for more than five minutes, so nothing outside the cluster reaches it. The message says why when the cluster's objects tell (a full address pool, an address already taken, no implementation installed, a loadBalancerClass nobody handles); otherwise the controller's events in the Service's details do.",
    reads: [refs.pools],
    run: (inputs, finding) => {
      const context = lbContextOf(inputs);

      return lbServices(inputs).flatMap((service) => {
        const report = analyzeService(service as never, context);

        if (!report.pending || report.pending.ageMs < pendingAfterMs) return [];

        return [
          finding(
            service,
            `No address for ${formatDuration(report.pending.ageMs)}: ${report.pending.reason ?? "the cluster's objects do not say why; see the Service's events"}`,
            undefined,
            `pending: ${report.pending.reason ?? ""}`,
          ),
        ];
      });
    },
  },
  {
    id: "lb-pool-exhausted",
    title: "Load-balancer address pool is running out",
    severity: "warning",
    remedy:
      "A MetalLB address pool has few or no free addresses: the next LoadBalancer Service that needs one stays pending. Add addresses to the pool, add a pool, or free addresses held by Services no longer needed.",
    reads: [refs.pools],
    run: (inputs, finding) => {
      const context = lbContextOf(inputs);

      if (!context.metallbPools || !context.services) return [];

      const pending = lbServices(inputs).filter(
        (service) => !statusAddresses((service as never as K8sObject).status?.loadBalancer?.ingress).length,
      );

      return poolUsages(context.metallbPools, context.services).flatMap(({ pool, size, used, free, large }) => {
        if (large || size === 0) return [];

        if (free === 0) {
          return [
            finding(
              kube(pool),
              `No address free: ${used} of ${size} used${
                pending.length
                  ? `; pending: ${pending
                      .slice(0, 5)
                      .map((each) => keyOf(each as never))
                      .join(", ")}`
                  : ""
              }`,
              "warning",
              `full ${size}`,
            ),
          ];
        }

        return free < Math.max(2, Math.ceil(size / 10))
          ? [
              finding(
                kube(pool),
                `${plural(free, "address", "addresses")} of ${size} free`,
                "info",
                `low ${free}/${size}`,
              ),
            ]
          : [];
      });
    },
  },
  {
    id: "lb-announcer-no-endpoint",
    title: "Load balancer traffic reaches a node that drops it",
    severity: "critical",
    remedy:
      "The node that announces the load balancer's address (MetalLB layer 2, kube-vip) is not Ready, or, with externalTrafficPolicy Local, runs no ready pod of the Service, so the traffic that reaches it is dropped. Check the speaker on that node and the pods' placement; the announcement should move to a node with a ready endpoint.",
    reads: [refs.l2Statuses],
    run: (inputs, finding) => {
      const context = lbContextOf(inputs);

      return lbServices(inputs).flatMap((service) => {
        const report = analyzeService(service as never, context);

        return report.blackHole ? [finding(service, report.blackHole)] : [];
      });
    },
  },
  {
    id: "lb-readiness-gate-failing",
    title: "Pods fail the load balancer's health check",
    severity: "warning",
    remedy:
      "The cloud load balancer marks these pods unhealthy (the AWS Load Balancer Controller's or GKE's readiness gate is false), so it sends them no traffic. The condition's reason says why: a failing health-check path or port, a security group, or a pod still starting.",
    run: (inputs, finding) => {
      if (!isLoaded(inputs, "pods")) return [];

      const failingByNamespace = new Map<string, K8sObject[]>();

      for (const pod of k8s(inputs.pods)) {
        if (!hasLbGates(pod)) continue;

        const failing = failingGatesOf(pod).filter(
          (gate) => ageMs(gate.since, inputs.now) >= conditionGraceMs || !gate.since,
        );

        if (failing.length) {
          failingByNamespace.set(pod.metadata.namespace ?? "", [
            ...(failingByNamespace.get(pod.metadata.namespace ?? "") ?? []),
            pod,
          ]);
        }
      }

      if (!failingByNamespace.size) return [];

      const context = lbContextOf(inputs);

      return inputs.services.flatMap((service) => {
        const failing = failingByNamespace.get(service.metadata.namespace ?? "");
        const selector = (service as never as K8sObject).spec?.selector as Record<string, string> | undefined;

        if (!failing || !selector || !Object.keys(selector).length) return [];

        const mine = failing.filter((pod) => matchesSelector(fromMatchLabels(selector), pod.metadata.labels));

        if (!mine.length) return [];

        const all = context.podsOf?.(service as never)?.length ?? mine.length;
        const gate = failingGatesOf(mine[0])[0];

        return [
          finding(
            service,
            `${mine.length} of ${plural(all, "pod")} fail the load balancer's health check${gate?.reason ? `: ${gate.reason}` : ""}`,
            mine.length >= all ? "critical" : undefined,
            mine
              .map((pod) => pod.metadata.name)
              .sort()
              .join(","),
          ),
        ];
      });
    },
  },
  {
    id: "lb-targets-unhealthy",
    title: "Cloud load balancer has unhealthy targets",
    severity: "critical",
    remedy:
      "The cloud load balancer's health checks fail for some or all of its targets, so it sends them no traffic. The reason of each target says why: a timeout, a wrong response code, a health-check port nothing listens on. Targets the Local traffic policy explains are not counted.",
    reads: [refs.gateways, refs.targetGroupBindings],
    run: (inputs, finding) => {
      const results = inputs.loadBalancers?.sweep?.results;

      if (!results) return [];

      const context = lbContextOf(inputs);
      const candidates = [
        ...lbServices(inputs).map((object) => ({ object, kind: "Service" as const })),
        ...inputs.ingresses.map((object) => ({ object, kind: "Ingress" as const })),
        ...gatewaysOf(inputs).map((object) => ({ object: kube(object), kind: "Gateway" as const })),
      ];

      return candidates.flatMap(({ object, kind }) => {
        const cloud = results[object.metadata.uid ?? ""];

        if (!cloud) return [];

        const report = analyze(kind, object as never, context, { cloud });
        const summary = report.cloud;

        if (!summary || (!summary.zeroHealthy && !summary.unhealthy)) return [];

        const first = report.rows.flatMap((row) => row.lines ?? []).find((line) => line.status === "error");

        return [
          finding(
            object,
            `${report.verdict.text}${first ? `: ${first.text}` : ""}`,
            summary.zeroHealthy ? "critical" : "warning",
            `${summary.zeroHealthy ? "none" : "some"} ${summary.unhealthy}`,
          ),
        ];
      });
    },
  },
  {
    id: "lb-cloud-state",
    title: "Cloud load balancer is failed or impaired",
    severity: "critical",
    remedy:
      "The cloud reports the load balancer as failed (it could not be set up) or impaired (it cannot scale or route in every zone). Look at the controller's events on the object and at the load balancer in the cloud's console.",
    reads: [refs.gateways],
    run: (inputs, finding) => {
      const results = inputs.loadBalancers?.sweep?.results;

      if (!results) return [];

      const objects = [...lbServices(inputs), ...inputs.ingresses, ...gatewaysOf(inputs).map(kube)];

      return objects.flatMap((object) => {
        const state = results[object.metadata.uid ?? ""];

        if (state?.state !== "ready") return [];

        return state.result.loadBalancers.flatMap((lb) =>
          lb.state === "failed" || lb.state === "active_impaired"
            ? [
                finding(
                  object,
                  `${lb.type} ${lb.name} is ${lb.state === "failed" ? "failed" : "impaired"}${lb.stateReason ? `: ${lb.stateReason}` : ""}`,
                  lb.state === "failed" ? "critical" : "warning",
                  `${lb.name} ${lb.state}`,
                ),
              ]
            : [],
        );
      });
    },
  },
  {
    id: "ingress-gce-backend-unhealthy",
    title: "Ingress backend unhealthy on Google Cloud",
    severity: "warning",
    remedy:
      "GKE's Ingress controller reports a backend of the load balancer as UNHEALTHY in the Ingress's ingress.kubernetes.io/backends annotation: its health check fails. Check the readiness probe of the backend's pods, which GKE uses for the health check, and the firewall rules for Google's health-check ranges.",
    run: (inputs, finding) =>
      inputs.ingresses.flatMap((ingress) => {
        const backends = gceBackends(ingress as never);

        if (!backends) return [];

        const entries = Object.entries(backends);
        const unhealthy = entries.filter(([, health]) => health === "UNHEALTHY").map(([name]) => name);

        return unhealthy.length
          ? [
              finding(
                ingress,
                `${unhealthy.length} of ${plural(entries.length, "backend")} UNHEALTHY: ${unhealthy.slice(0, 3).join(", ")}`,
                unhealthy.length === entries.length ? "critical" : undefined,
                unhealthy.sort().join(","),
              ),
            ]
          : [];
      }),
  },
  {
    id: "service-port-name-missing",
    title: "Load balancer port names a container port no pod has",
    severity: "warning",
    remedy:
      "A port of the Service has a named targetPort, and no pod the Service selects declares a container port of that name, so no pod gets the port's traffic. Name the container port in the pods, or use the port number.",
    run: (inputs, finding) => {
      if (!isLoaded(inputs, "pods")) return [];

      const context = lbContextOf(inputs);

      return lbServices(inputs).flatMap((service) =>
        missingPortNames(service as never, context.podsOf?.(service as never)).map((name) =>
          finding(service, `No pod it selects declares a container port named ${name}`, undefined, name),
        ),
      );
    },
  },
  {
    id: "ingress-missing-service-port",
    title: "Ingress sends to a port its Service does not have",
    severity: "warning",
    remedy:
      "A path of the Ingress names a port, by number or by name, that its Service does not have: the controller has nowhere to send those requests and answers them with an error. Use one of the Service's ports.",
    run: (inputs, finding) => {
      if (!isLoaded(inputs, "services")) return [];

      const services = new Map(
        inputs.services.map((service) => [keyOf(service as never), service as never as K8sObject]),
      );

      return inputs.ingresses
        .flatMap((ingress) =>
          ingressBackendServices(ingress as never).flatMap(({ name, port }) => {
            const service = services.get(`${ingress.metadata.namespace}/${name}`);
            const ports = (service?.spec?.ports ?? []) as { port: number; name?: string }[];

            return service && port !== undefined && !ports.some((each) => each.port === port || each.name === port)
              ? [finding(ingress, `Service ${name} has no port ${port}`, undefined, `${name}:${port}`)]
              : [];
          }),
        )
        .filter(
          (each, index, all) =>
            all.findIndex((other) => other.uid === each.uid && other.evidence === each.evidence) === index,
        );
    },
  },
  {
    id: "gateway-not-ready",
    title: "Gateway not accepted or not programmed",
    severity: "critical",
    remedy:
      "The Gateway's controller reports it not Accepted (it refuses the Gateway) or not Programmed (it could not set up the data plane, often for want of an address), for more than two minutes. The condition's reason and message say why.",
    reads: [refs.gateways],
    run: (inputs, finding) =>
      gatewaysOf(inputs).flatMap((gateway) =>
        ["Accepted", "Programmed"].flatMap((type) => {
          const condition = failingCondition(gateway.status?.conditions, type, gateway, inputs.now);

          return condition
            ? [
                finding(
                  kube(gateway),
                  explainCondition(condition, gateway.metadata).text,
                  undefined,
                  `${type} ${condition.reason ?? ""}`,
                ),
              ]
            : [];
        }),
      ),
  },
  {
    id: "gateway-listener-not-ready",
    title: "Gateway listener has problems",
    severity: "warning",
    remedy:
      "A listener of the Gateway is not Programmed, not Accepted, has references that do not resolve (a certificate Secret), or conflicts with another listener on the same port, for more than two minutes. Its routes get no traffic on it.",
    reads: [refs.gateways],
    run: (inputs, finding) =>
      gatewaysOf(inputs).flatMap((gateway) =>
        ((gateway.status?.listeners ?? []) as { name: string; conditions?: Condition[] }[]).flatMap((listener) =>
          ["Accepted", "Programmed", "ResolvedRefs", "Conflicted"].flatMap((type) => {
            const condition = failingCondition(listener.conditions, type, gateway, inputs.now);

            return condition && conditionStatus(condition) === "error"
              ? [
                  finding(
                    kube(gateway),
                    `Listener ${listener.name}: ${explainCondition(condition, gateway.metadata).text}`,
                    undefined,
                    `${listener.name} ${type} ${condition.reason ?? ""}`,
                  ),
                ]
              : [];
          }),
        ),
      ),
  },
  {
    id: "route-not-accepted",
    title: "Route refused by its Gateway, or its backends do not resolve",
    severity: "warning",
    remedy:
      "A parent Gateway does not accept the route (Accepted is False), or a backend it names does not resolve (ResolvedRefs is False: a missing Service or port, or no ReferenceGrant for another namespace), for more than two minutes. The Traffic Map shows the whole path.",
    reads: [refs.gateways, ...refs.routes],
    run: (inputs, finding) => {
      const context = lbContextOf(inputs);
      const routes = context.routes ?? [];

      if (!routes.length) return [];

      return gatewaysOf(inputs).flatMap((gateway) =>
        routeProblems(gateway, routes, inputs.now).map(({ route, condition }) =>
          finding(
            kube(route),
            `${keyOf(gateway)}: ${explainCondition(condition, route.metadata).text}`,
            undefined,
            `${keyOf(gateway)} ${condition.type} ${condition.reason ?? ""}`,
          ),
        ),
      );
    },
  },
];

/**
 * The objects whose cloud side the background sweep reads: those the free signals of the cluster's
 * objects mark suspicious, with tied cloud credentials. A healthy cluster gives none.
 */
export const sweepItemsOf = (inputs: CheckInputs): SweepItem[] => {
  if (!inputs.loadBalancers?.cloud) return [];

  const context = lbContextOf(inputs);
  const objects = [
    ...lbServices(inputs).map((object) => ({ object: object as unknown as K8sObject, kind: "Service" as const })),
    ...inputs.ingresses.map((object) => ({ object: object as unknown as K8sObject, kind: "Ingress" as const })),
    ...gatewaysOf(inputs).map((object) => ({ object, kind: "Gateway" as const })),
  ];

  return objects.flatMap(({ object, kind }) => {
    const report = analyze(kind, object, context);

    return report.suspicious && report.refs.length && object.metadata.uid
      ? [
          {
            uid: object.metadata.uid,
            kind,
            namespace: object.metadata.namespace ?? "",
            name: object.metadata.name,
            refs: report.refs,
          },
        ]
      : [];
  });
};
