/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { commandName, detectionOf, optionValue, serverHost } from "../../../common/detection";

import type { Detection, DetectionSignals } from "../../../common/provider";

/** The application id of the AKS API server, which kubelogin asks a token for. */
export const aksServerApplicationId = "6dae42f8-4368-4678-94ff-3960e28e3630";

const aksHost = /\.(?:hcp|privatelink)\.([a-z0-9]+)\.azmk8s\.io$/;

/** Recognises an AKS cluster from its API host or its kubelogin plugin. */
export const detectAks = (signals: DetectionSignals): Detection | undefined => {
  const exec = signals.exec;
  const plugin =
    commandName(exec) === "kubelogin" &&
    optionValue(exec?.args ?? [], "--server-id", "--serverid") === aksServerApplicationId;
  const host = serverHost(signals.server);
  const region = aksHost.exec(host)?.[1];

  return detectionOf(
    [
      plugin ? { kind: "credential-plugin", detail: "kubelogin for the AKS server" } : undefined,
      host.endsWith(".azmk8s.io") ? { kind: "api-host", detail: "*.azmk8s.io" } : undefined,
    ],
    { region },
  );
};
