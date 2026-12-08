/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { ApfDumpSourceRunner } from "./apf-dump";
import { HealthSourceRunner } from "./k8s-health";
import { ObjectsSourceRunner } from "./k8s-objects";
import { PrometheusSourceRunner } from "./k8s-prometheus";
import { sourceRunnerFactoryInjectionToken } from "./source-runner";

export const prometheusRunnerFactoryInjectable = getInjectable({
  id: "control-plane-k8s-prometheus-runner",
  instantiate: () => ({
    kind: "k8s-prometheus" as const,
    create: (source) =>
      source.format === "apf-csv" ? new ApfDumpSourceRunner(source) : new PrometheusSourceRunner(source),
  }),
  injectionToken: sourceRunnerFactoryInjectionToken,
});

export const healthRunnerFactoryInjectable = getInjectable({
  id: "control-plane-k8s-health-runner",
  instantiate: () => ({ kind: "k8s-health" as const, create: (source) => new HealthSourceRunner(source) }),
  injectionToken: sourceRunnerFactoryInjectionToken,
});

export const objectsRunnerFactoryInjectable = getInjectable({
  id: "control-plane-k8s-objects-runner",
  instantiate: () => ({ kind: "k8s-objects" as const, create: (source) => new ObjectsSourceRunner(source) }),
  injectionToken: sourceRunnerFactoryInjectionToken,
});
