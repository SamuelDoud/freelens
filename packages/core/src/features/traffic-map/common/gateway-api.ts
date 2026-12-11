/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// The parts of the Gateway API objects, and of Ingresses and Services, that the traffic map reads.
// Every field is optional where a cluster may leave it out: the objects come from the cluster as
// they are, not as the specification says they should be.

export const gatewayApiGroup = "gateway.networking.k8s.io";

export type RouteKind = "HTTPRoute" | "GRPCRoute" | "TLSRoute" | "TCPRoute" | "UDPRoute";

export const routeKinds: readonly RouteKind[] = ["HTTPRoute", "GRPCRoute", "TLSRoute", "TCPRoute", "UDPRoute"];

export const isRouteKind = (kind: string): kind is RouteKind => (routeKinds as readonly string[]).includes(kind);

export type GatewayApiKind = "GatewayClass" | "Gateway" | "ReferenceGrant" | RouteKind;

/** The Gateway API resources the traffic map lists and watches, when the cluster serves them. */
export const gatewayApiResources: readonly { kind: GatewayApiKind; plural: string }[] = [
  { kind: "GatewayClass", plural: "gatewayclasses" },
  { kind: "Gateway", plural: "gateways" },
  { kind: "HTTPRoute", plural: "httproutes" },
  { kind: "GRPCRoute", plural: "grpcroutes" },
  { kind: "TLSRoute", plural: "tlsroutes" },
  { kind: "TCPRoute", plural: "tcproutes" },
  { kind: "UDPRoute", plural: "udproutes" },
  { kind: "ReferenceGrant", plural: "referencegrants" },
];

export interface ObjectMeta {
  readonly name: string;
  readonly namespace?: string;
  readonly uid?: string;
  readonly creationTimestamp?: string;
  readonly generation?: number;
  readonly labels?: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>>;
}

export interface Condition {
  readonly type: string;
  readonly status: string;
  readonly reason?: string;
  readonly message?: string;
  readonly observedGeneration?: number;
}

export interface LabelSelector {
  readonly matchLabels?: Readonly<Record<string, string>>;
  readonly matchExpressions?: readonly { key: string; operator: string; values?: readonly string[] }[];
}

export interface GatewayClassObject {
  readonly metadata: ObjectMeta;
  readonly spec?: { readonly controllerName?: string; readonly description?: string };
  readonly status?: { readonly conditions?: readonly Condition[] };
}

export interface RouteGroupKind {
  readonly group?: string;
  readonly kind: string;
}

export interface SecretObjectReference {
  readonly group?: string;
  readonly kind?: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface Listener {
  readonly name: string;
  readonly hostname?: string;
  readonly port: number;
  readonly protocol: string;
  readonly tls?: { readonly mode?: string; readonly certificateRefs?: readonly SecretObjectReference[] };
  readonly allowedRoutes?: {
    readonly namespaces?: { readonly from?: string; readonly selector?: LabelSelector };
    readonly kinds?: readonly RouteGroupKind[];
  };
}

export interface ListenerStatus {
  readonly name: string;
  readonly attachedRoutes?: number;
  readonly supportedKinds?: readonly RouteGroupKind[];
  readonly conditions?: readonly Condition[];
}

export interface GatewayObject {
  readonly metadata: ObjectMeta;
  readonly spec?: {
    readonly gatewayClassName?: string;
    readonly listeners?: readonly Listener[];
    readonly addresses?: readonly { readonly type?: string; readonly value?: string }[];
  };
  readonly status?: {
    readonly addresses?: readonly { readonly type?: string; readonly value?: string }[];
    readonly conditions?: readonly Condition[];
    readonly listeners?: readonly ListenerStatus[];
  };
}

export interface ParentReference {
  readonly group?: string;
  readonly kind?: string;
  readonly namespace?: string;
  readonly name: string;
  readonly sectionName?: string;
  readonly port?: number;
}

export interface BackendRef {
  readonly group?: string;
  readonly kind?: string;
  readonly name: string;
  readonly namespace?: string;
  readonly port?: number;
  readonly weight?: number;
}

export interface StringMatch {
  readonly type?: string;
  readonly name: string;
  readonly value: string;
}

export interface HttpRouteMatch {
  readonly path?: { readonly type?: string; readonly value?: string };
  readonly headers?: readonly StringMatch[];
  readonly queryParams?: readonly StringMatch[];
  readonly method?: string;
}

export interface GrpcRouteMatch {
  readonly method?: { readonly type?: string; readonly service?: string; readonly method?: string };
  readonly headers?: readonly StringMatch[];
}

export interface RouteRule {
  readonly name?: string;
  readonly matches?: readonly (HttpRouteMatch & GrpcRouteMatch)[];
  readonly filters?: readonly { readonly type: string }[];
  readonly backendRefs?: readonly BackendRef[];
}

export interface RouteParentStatus {
  readonly parentRef: ParentReference;
  readonly controllerName?: string;
  readonly conditions?: readonly Condition[];
}

export interface RouteObject {
  readonly kind: RouteKind;
  readonly metadata: ObjectMeta;
  readonly spec?: {
    readonly parentRefs?: readonly ParentReference[];
    readonly hostnames?: readonly string[];
    readonly rules?: readonly RouteRule[];
  };
  readonly status?: { readonly parents?: readonly RouteParentStatus[] };
}

export interface ReferenceGrantObject {
  readonly metadata: ObjectMeta;
  readonly spec?: {
    readonly from?: readonly { readonly group?: string; readonly kind: string; readonly namespace: string }[];
    readonly to?: readonly { readonly group?: string; readonly kind: string; readonly name?: string }[];
  };
}

export interface IngressBackend {
  readonly service?: { readonly name: string; readonly port?: { readonly number?: number; readonly name?: string } };
  readonly resource?: { readonly apiGroup?: string; readonly kind: string; readonly name: string };
}

export interface IngressObject {
  readonly metadata: ObjectMeta;
  readonly spec?: {
    readonly ingressClassName?: string;
    readonly defaultBackend?: IngressBackend;
    readonly rules?: readonly {
      readonly host?: string;
      readonly http?: {
        readonly paths?: readonly {
          readonly path?: string;
          readonly pathType?: string;
          readonly backend: IngressBackend;
        }[];
      };
    }[];
    readonly tls?: readonly { readonly hosts?: readonly string[]; readonly secretName?: string }[];
  };
  readonly status?: {
    readonly loadBalancer?: { readonly ingress?: readonly { readonly ip?: string; readonly hostname?: string }[] };
  };
}

export interface IngressClassObject {
  readonly metadata: ObjectMeta;
  readonly spec?: { readonly controller?: string };
}

export interface ServiceObject {
  readonly metadata: ObjectMeta;
  readonly spec?: {
    readonly type?: string;
    readonly ports?: readonly { readonly name?: string; readonly port: number; readonly protocol?: string }[];
    readonly externalName?: string;
  };
}

export interface NamespaceObject {
  readonly metadata: ObjectMeta;
}

/** What is known of a Service a route or an Ingress sends to. */
export type ServiceLookup =
  | { readonly state: "found"; readonly service: ServiceObject }
  | { readonly state: "missing" }
  | { readonly state: "unknown"; readonly reason: string };

/** The endpoints of a Service, from its EndpointSlices, when the user asked for them. */
export interface ServiceEndpoints {
  readonly endpoints: readonly {
    readonly name: string;
    readonly ready: boolean;
    readonly terminating: boolean;
    readonly pod?: string;
    readonly node?: string;
  }[];
  readonly error?: string;
  /** Shown to the user as all or only the not-ready ones; the counts in the notes stay those of all. */
  readonly onlyNotReady?: boolean;
}

/** The namespaces whose EndpointSlices were all read for every Service in them, and what is shown of them. */
export interface EndpointsRead {
  readonly namespaces: ReadonlySet<string>;
  readonly onlyNotReady: boolean;
}

/** Everything the traffic map is built from. */
export interface TrafficInputs {
  readonly gatewayClasses: readonly GatewayClassObject[];
  readonly gateways: readonly GatewayObject[];
  readonly routes: readonly RouteObject[];
  readonly referenceGrants: readonly ReferenceGrantObject[];
  readonly ingresses: readonly IngressObject[];
  readonly ingressClasses: readonly IngressClassObject[];
  /** The namespaces with their labels, for listeners that select namespaces; undefined when not loaded. */
  readonly namespaces?: readonly NamespaceObject[];
  /** What is known of a Service, by "namespace/name"; undefined while it is being read. */
  readonly service: (namespace: string, name: string) => ServiceLookup | undefined;
  /** The endpoints of the Services the user expanded, by "namespace/name". */
  readonly endpoints?: ReadonlyMap<string, ServiceEndpoints>;
  /** A Service of these namespaces without an entry in `endpoints` has no endpoints. */
  readonly endpointsRead?: EndpointsRead;
  /**
   * The verdict on the load balancer of a LoadBalancer Service, a Gateway or an Ingress, from what is
   * already known: it never makes a call of its own. Undefined for anything else.
   */
  readonly loadBalancer?: (
    kind: "Service" | "Gateway" | "Ingress",
    namespace: string,
    name: string,
  ) => { readonly status: "ok" | "warning" | "error" | "unknown"; readonly text: string } | undefined;
}

export const namespacedName = (namespace: string | undefined, name: string) =>
  namespace ? `${namespace}/${name}` : name;

/** The condition of a type, if the object reports it. */
export const conditionOf = (conditions: readonly Condition[] | undefined, type: string) =>
  conditions?.find((condition) => condition.type === type);

export const createdAt = (meta: ObjectMeta) => Date.parse(meta.creationTimestamp ?? "") || 0;
