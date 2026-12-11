/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import { analyzeGateway, analyzeIngress, analyzeService } from "../common/analyze";
import loadBalancerEnvironmentInjectable from "./load-balancer-environment.injectable";
import loadBalancerSweepInjectable from "./load-balancer-sweep.injectable";

import type { IObservableValue } from "mobx";

import type { TrafficInputs } from "../../traffic-map/common/gateway-api";
import type { K8sObject } from "../common/objects";

export interface TrafficMapMarkers {
  /**
   * While the map is open: reads the LoadBalancer Services and the Gateways' Services once, unless
   * the Services list is loaded already. Returns what stops it.
   */
  open(): () => void;
  /** Reads them again, with the map's Refresh. */
  refresh(): void;
  /** Changes when they were read: the markers changed. */
  readonly version: IObservableValue<number>;
  /** The verdicts on the map's load balancers, from what is known: no call is made for them. */
  verdicts(inputs: TrafficInputs): NonNullable<TrafficInputs["loadBalancer"]>;
}

const itemsOf = (answer: unknown) => ((answer as { items?: K8sObject[] } | undefined)?.items ?? []) as K8sObject[];

const trafficMapMarkersInjectable = getInjectable({
  id: "traffic-map-load-balancer-markers",
  instantiate: (di): TrafficMapMarkers => {
    const environment = di.inject(loadBalancerEnvironmentInjectable);
    const sweep = di.inject(loadBalancerSweepInjectable);
    const version = observable.box(0);
    let read: readonly K8sObject[] | undefined;
    let openCount = 0;

    const readServices = async () => {
      if (environment.context().services) return;

      // Each list is one request; a selector the API server does not take only leaves its Services out.
      const lists = await Promise.all(
        (
          [
            { fieldSelector: "spec.type=LoadBalancer" },
            { labelSelector: "gateway.networking.k8s.io/gateway-name" },
            { labelSelector: "gateway.envoyproxy.io/owning-gateway-name" },
          ] as Record<string, string>[]
        ).map((query) => environment.get("/api/v1/services", query).then(itemsOf, () => [])),
      );
      const byUid = new Map(
        lists
          .flat()
          .map((service) => [
            service.metadata.uid ?? `${service.metadata.namespace}/${service.metadata.name}`,
            service,
          ]),
      );

      read = [...byUid.values()];
      runInAction(() => version.set(version.get() + 1));
    };

    return {
      open: () => {
        openCount += 1;

        if (openCount === 1) void readServices();

        return () => {
          openCount = Math.max(0, openCount - 1);

          if (!openCount) read = undefined;
        };
      },
      refresh: () => {
        if (openCount) void readServices();
      },
      version,
      verdicts: (inputs) => {
        const results = sweep.report()?.results ?? {};
        const context = environment.context({
          ...environment.storedLists(),
          ...(read && !environment.context().services ? { services: read } : {}),
          ...(sweep.cloud() ? { cloud: sweep.cloud() } : {}),
          // The map reads the Services its routes and Ingresses send to: it knows which are missing.
          lookupService: (namespace, name) => {
            const lookup = inputs.service(namespace, name);

            return lookup?.state === "found"
              ? (lookup.service as unknown as K8sObject)
              : lookup?.state === "missing"
                ? null
                : undefined;
          },
        });
        const cloudOf = (object: K8sObject) => (object.metadata.uid ? results[object.metadata.uid] : undefined);

        return (kind, namespace, name) => {
          if (kind === "Service") {
            const lookup = inputs.service(namespace, name);

            if (lookup?.state !== "found") return undefined;

            const service = lookup.service as unknown as K8sObject;

            return analyzeService(service, context, { cloud: cloudOf(service) }).verdict;
          }

          if (kind === "Gateway") {
            const gateway = inputs.gateways.find(
              (each) => each.metadata.name === name && (each.metadata.namespace ?? "") === namespace,
            ) as unknown as K8sObject | undefined;

            return gateway && analyzeGateway(gateway, context, { cloud: cloudOf(gateway) }).verdict;
          }

          const ingress = inputs.ingresses.find(
            (each) => each.metadata.name === name && (each.metadata.namespace ?? "") === namespace,
          ) as unknown as K8sObject | undefined;

          return ingress && analyzeIngress(ingress, context, { cloud: cloudOf(ingress) }).verdict;
        };
      },
    };
  },
});

export default trafficMapMarkersInjectable;
