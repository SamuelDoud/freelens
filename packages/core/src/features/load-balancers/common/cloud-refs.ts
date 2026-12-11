/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { keyOf, statusAddresses } from "./objects";

import type { CloudLbRef } from "./cloud";
import type { LbContext } from "./context";
import type { K8sObject } from "./objects";

/**
 * The name of an AWS load balancer from its DNS name: `[internal-]<name>-<id>.<region>.elb.amazonaws.com`
 * (ALB, Classic) or `<name>-<id>.elb.<region>.amazonaws.com` (NLB), also in the China partition.
 */
export const awsLbNameOfHost = (hostname: string): string | undefined => {
  const host = hostname.toLowerCase();

  if (!/\.elb\.([a-z0-9-]+\.)?amazonaws\.com(\.cn)?$|\.[a-z0-9-]+\.elb\.amazonaws\.com(\.cn)?$/.test(host))
    return undefined;

  const label = host.split(".")[0].replace(/^internal-/, "");
  const dash = label.lastIndexOf("-");
  const name = dash > 0 ? label.slice(0, dash) : undefined;

  return name && /^[a-z0-9-]{1,32}$/.test(name) ? name : undefined;
};

/** The name in-tree Kubernetes (cloud-provider-aws) gives a Service's load balancer: "a" and its UID without dashes, cut to 32. */
export const inTreeAwsLbName = (uid: string) => `a${uid.replace(/-/g, "")}`.slice(0, 32);

const awsTypeAnnotation = "service.beta.kubernetes.io/aws-load-balancer-type";

/** The AWS Load Balancer Controller handles a Service, rather than the in-tree code. */
const handledByAwsController = (service: K8sObject) =>
  service.spec?.loadBalancerClass === "service.k8s.aws/nlb" ||
  ["external", "nlb-ip"].includes(service.metadata.annotations?.[awsTypeAnnotation] ?? "");

const bindingsOf = (
  context: LbContext,
  namespace: string | undefined,
  services: ReadonlySet<string>,
  labelled?: string,
) =>
  (context.targetGroupBindings ?? []).filter(
    (binding) =>
      binding.metadata.namespace === namespace &&
      services.has(binding.spec?.serviceRef?.name) &&
      (!labelled || Object.keys(binding.metadata.labels ?? {}).some((key) => key.startsWith(labelled))) &&
      typeof binding.spec?.targetGroupARN === "string",
  );

const targetGroupsRef = (bindings: readonly K8sObject[], withService: boolean): CloudLbRef[] =>
  bindings.length
    ? [
        {
          cloud: "aws",
          type: "target-groups",
          targetGroups: bindings.map((binding) => ({
            arn: String(binding.spec.targetGroupARN),
            label: `${withService ? `${binding.spec.serviceRef?.name} ` : ""}port ${binding.spec.serviceRef?.port ?? "?"}`,
          })),
        },
      ]
    : [];

const hostnameRefs = (object: K8sObject, classic: boolean, service?: string): CloudLbRef[] =>
  [
    ...new Set(
      [
        ...statusAddresses(object.status?.loadBalancer?.ingress),
        ...((object.status?.addresses ?? []) as { value?: string }[]).map(({ value }) => value ?? ""),
      ]
        .map(awsLbNameOfHost)
        .filter((name): name is string => Boolean(name)),
    ),
  ].map((name) => ({ cloud: "aws", type: "load-balancer", name, classic, ...(service ? { service } : {}) }));

const negStatusRef = (service: K8sObject): CloudLbRef[] => {
  try {
    const status = JSON.parse(service.metadata.annotations?.["cloud.google.com/neg-status"] ?? "") as {
      network_endpoint_groups?: Record<string, string>;
      zones?: string[];
    };
    const negs = Object.entries(status.network_endpoint_groups ?? {}).flatMap(([port, name]) =>
      (status.zones ?? []).map((zone) => ({ name, zone, label: `port ${port}, ${zone}` })),
    );

    return negs.length ? [{ cloud: "gcp", type: "negs", negs }] : [];
  } catch {
    return [];
  }
};

const names = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((each) => each.trim().split("/").pop() ?? "")
    .filter((each) => /^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/.test(each));

/** Where a LoadBalancer Service's cloud load balancer is; nothing without tied cloud credentials. */
export const serviceCloudRefs = (service: K8sObject, context: LbContext): CloudLbRef[] => {
  if (context.cloud === "aws") {
    const bindings = bindingsOf(context, service.metadata.namespace, new Set([service.metadata.name]));

    if (bindings.length) return targetGroupsRef(bindings, false);

    if (handledByAwsController(service)) return hostnameRefs(service, false, keyOf(service));

    const classic = service.metadata.annotations?.[awsTypeAnnotation] !== "nlb";
    const uid = service.metadata.uid;

    return uid
      ? [{ cloud: "aws", type: "load-balancer", name: inTreeAwsLbName(uid), classic, service: keyOf(service) }]
      : [];
  }

  if (context.cloud === "gcp") {
    const backendService = names(service.metadata.annotations?.["service.kubernetes.io/backend-service"]);

    return [
      ...negStatusRef(service),
      ...(backendService.length
        ? [{ cloud: "gcp" as const, type: "backend-services" as const, names: backendService, regional: true }]
        : []),
    ];
  }

  return [];
};

/** The Services an Ingress sends to. */
export const ingressBackendServices = (ingress: K8sObject): { name: string; port?: string | number }[] => {
  const spec = ingress.spec ?? {};
  const backends = [
    ...((spec.rules ?? []) as any[]).flatMap((rule) => ((rule.http?.paths ?? []) as any[]).map((path) => path.backend)),
    spec.defaultBackend,
  ];

  return backends
    .map((backend) => backend?.service)
    .filter(
      (service): service is { name: string; port?: { number?: number; name?: string } } =>
        typeof service?.name === "string",
    )
    .map((service) => ({ name: service.name, port: service.port?.number ?? service.port?.name }));
};

/** Ingress-GCE's backends: `ingress.kubernetes.io/backends`, a JSON map of backend service to health. */
export const gceBackends = (ingress: K8sObject): Record<string, string> | undefined => {
  try {
    const parsed = JSON.parse(ingress.metadata.annotations?.["ingress.kubernetes.io/backends"] ?? "") as unknown;

    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : undefined;
  } catch {
    return undefined;
  }
};

const ingressClassOf = (ingress: K8sObject) =>
  (ingress.spec?.ingressClassName as string | undefined) ??
  ingress.metadata.annotations?.["kubernetes.io/ingress.class"];

export const ingressCloudRefs = (ingress: K8sObject, context: LbContext): CloudLbRef[] => {
  if (context.cloud === "aws") {
    const services = new Set(ingressBackendServices(ingress).map(({ name }) => name));
    const bindings = bindingsOf(context, ingress.metadata.namespace, services, "ingress.k8s.aws/");

    return bindings.length ? targetGroupsRef(bindings, true) : hostnameRefs(ingress, false);
  }

  if (context.cloud === "gcp") {
    const backends = Object.keys(gceBackends(ingress) ?? {}).filter((name) => names(name).length);

    return backends.length
      ? [
          {
            cloud: "gcp",
            type: "backend-services",
            names: backends,
            regional: ingressClassOf(ingress) === "gce-internal",
          },
        ]
      : [];
  }

  return [];
};

export const gatewayCloudRefs = (gateway: K8sObject, context: LbContext): CloudLbRef[] => {
  if (context.cloud === "aws") return hostnameRefs(gateway, false);

  if (context.cloud === "gcp") {
    const backendServices = names(gateway.metadata.annotations?.["networking.gke.io/backend-services"]);
    const className = String(gateway.spec?.gatewayClassName ?? "");

    return backendServices.length
      ? [{ cloud: "gcp", type: "backend-services", names: backendServices, regional: /rilb|regional/.test(className) }]
      : [];
  }

  return [];
};
