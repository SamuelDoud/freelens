/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { analyze } from "../common/analyze";
import { ingressBackendServices } from "../common/cloud-refs";
import { endpointsFromSlices } from "../common/endpoints";

import type { LbEvent, LbReport, ObjectFacts } from "../common/analyze";
import type { CloudLbRef, CloudLbState } from "../common/cloud";
import type { LbContext } from "../common/context";
import type { K8sObject, LbObjectKind } from "../common/objects";
import type { LoadBalancerEnvironment } from "./load-balancer-environment.injectable";

/** What is read around one object beyond the stores: its endpoints and events, and the lists the stores lack. */
export interface Surroundings {
  readonly extra: Partial<LbContext>;
  readonly facts: Omit<ObjectFacts, "cloud">;
  /** What could not be read, such as a list the user may not read. */
  readonly failures: readonly string[];
}

const eventWindowMs = 60 * 60_000;
const maxBackendsRead = 10;

const itemsOf = (answer: unknown) => ((answer as { items?: K8sObject[] } | undefined)?.items ?? []) as K8sObject[];

const eventTime = (event: any) =>
  Date.parse(event.lastTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp ?? "") || 0;

export const eventsOf = (items: readonly K8sObject[], now: number): LbEvent[] =>
  items
    .map((event: any) => ({ event, at: eventTime(event) }))
    .filter(({ at }) => at && now - at <= eventWindowMs)
    .map(({ event, at }) => ({
      type: String(event.type ?? "Normal"),
      reason: String(event.reason ?? ""),
      message: String(event.message ?? "").slice(0, 300),
      ageMs: Math.max(0, now - at),
      ...(event.count ? { count: Number(event.count) } : {}),
    }));

const statusOf = (error: unknown) =>
  (error as { statusCode?: number; code?: number })?.statusCode ?? (error as { code?: number })?.code;

const selector = (labels: Record<string, string>) =>
  Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(",");

/** Reads what the analysis of one object needs and the stores do not hold, each part on its own. */
export const readSurroundings = async (
  environment: LoadBalancerEnvironment,
  kind: LbObjectKind,
  object: K8sObject,
): Promise<Surroundings> => {
  const { namespace = "", name, uid } = object.metadata;
  const stored = environment.storedLists();
  const context = environment.context(stored);
  const cloud = await environment.cloud();
  const failures: string[] = [];
  const extra: { -readonly [Key in keyof LbContext]?: LbContext[Key] } = { ...stored };
  const facts: { endpoints?: ObjectFacts["endpoints"]; slicePorts?: string[]; events?: LbEvent[] } = {};
  const attempt = async (what: string, read: () => Promise<void>) => {
    try {
      await read();
    } catch (error) {
      const status =
        (error as { statusCode?: number; code?: number })?.statusCode ?? (error as { code?: number })?.code;

      failures.push(status === 403 ? `You may not read ${what}.` : `${what} could not be read.`);
    }
  };
  const ns = encodeURIComponent(namespace);
  const reads: Promise<void>[] = [];

  if (uid) {
    reads.push(
      attempt("its events", async () => {
        facts.events = eventsOf(
          itemsOf(
            await environment.get(`/api/v1/namespaces/${ns}/events`, { fieldSelector: `involvedObject.uid=${uid}` }),
          ),
          Date.now(),
        );
      }),
    );
  }

  if (kind === "Service") {
    reads.push(
      attempt("its EndpointSlices", async () => {
        const slices = itemsOf(
          await environment.get(`/apis/discovery.k8s.io/v1/namespaces/${ns}/endpointslices`, {
            labelSelector: `kubernetes.io/service-name=${name}`,
          }),
        );

        facts.endpoints = endpointsFromSlices(slices);
        facts.slicePorts = [
          ...new Set(
            slices
              .filter((slice) => ((slice as { endpoints?: unknown[] }).endpoints ?? []).length)
              .flatMap((slice) =>
                ((slice as { ports?: { name?: string }[] }).ports ?? []).map(({ name: port }) => port ?? ""),
              ),
          ),
        ];
      }),
    );

    const metallb = environment.versionOf("metallb.io", "IPAddressPool");

    if (metallb && !context.metallbPools) {
      reads.push(
        attempt("the MetalLB address pools", async () => {
          extra.metallbPools = itemsOf(await environment.get(`/apis/metallb.io/${metallb}/ipaddresspools`));
        }),
      );
    }

    const l2 = environment.versionOf("metallb.io", "ServiceL2Status");

    if (l2 && !context.l2Statuses) {
      reads.push(
        attempt("MetalLB's layer 2 status", async () => {
          extra.l2Statuses = itemsOf(
            await environment.get(`/apis/metallb.io/${l2}/servicel2statuses`, {
              labelSelector: selector({ "metallb.io/service-name": name, "metallb.io/service-namespace": namespace }),
            }),
          );
        }),
      );
    }
  }

  const bindings = environment.versionOf("elbv2.k8s.aws", "TargetGroupBinding");

  if (cloud === "aws" && bindings && !context.targetGroupBindings && kind !== "Gateway") {
    reads.push(
      attempt("the TargetGroupBindings", async () => {
        extra.targetGroupBindings = itemsOf(
          await environment.get(`/apis/elbv2.k8s.aws/${bindings}/namespaces/${ns}/targetgroupbindings`),
        );
      }),
    );
  }

  if (!context.services) {
    reads.push(
      attempt("the Services", async () => {
        const found: K8sObject[] = [];
        const lookups = new Map<string, K8sObject | null>();

        // Not every API server selects Services by type; without it, what needs every load balancer is left out.
        const all = await environment
          .get("/api/v1/services", { fieldSelector: "spec.type=LoadBalancer" })
          .then(itemsOf, () => undefined);

        found.push(...(all ?? []));

        if (kind === "Gateway") {
          found.push(
            ...itemsOf(
              await environment.get(`/api/v1/namespaces/${ns}/services`, {
                labelSelector: `gateway.networking.k8s.io/gateway-name=${name}`,
              }),
            ),
            ...itemsOf(
              await environment.get("/api/v1/services", {
                labelSelector: selector({
                  "gateway.envoyproxy.io/owning-gateway-name": name,
                  "gateway.envoyproxy.io/owning-gateway-namespace": namespace,
                }),
              }),
            ),
          );
        }

        if (kind === "Ingress") {
          for (const backend of ingressBackendServices(object).slice(0, maxBackendsRead)) {
            const key = `${namespace}/${backend.name}`;

            if (lookups.has(key)) continue;

            try {
              const service = (await environment.get(
                `/api/v1/namespaces/${ns}/services/${encodeURIComponent(backend.name)}`,
              )) as K8sObject;

              lookups.set(key, service);
              found.push(service);
            } catch (error) {
              if (statusOf(error) === 404) lookups.set(key, null);
            }
          }

          extra.lookupService = (serviceNamespace, serviceName) => lookups.get(`${serviceNamespace}/${serviceName}`);
        }

        // The same Service can come in more than one list.
        if (all)
          extra.services = [
            ...new Map(
              found.map((service) => [`${service.metadata.namespace}/${service.metadata.name}`, service]),
            ).values(),
          ];
      }),
    );
  }

  await Promise.all(reads);

  return { extra: { ...extra, ...(cloud ? { cloud } : {}) }, facts, failures };
};

export type ReadCloud = (refs: readonly CloudLbRef[], fresh: boolean) => Promise<CloudLbState>;

/** One read of an object's load balancer, the cloud included: for the AI tool. */
export const readLoadBalancer = async (
  environment: LoadBalancerEnvironment,
  readCloud: ReadCloud,
  kind: LbObjectKind,
  object: K8sObject,
): Promise<{ report: LbReport; failures: readonly string[] }> => {
  const around = await readSurroundings(environment, kind, object);
  const context = environment.context(around.extra);
  const refs = analyze(kind, object, context, around.facts).refs;
  const cloud = refs.length ? await readCloud(refs, false) : undefined;

  return {
    report: analyze(kind, object, context, { ...around.facts, ...(cloud ? { cloud } : {}) }),
    failures: around.failures,
  };
};
