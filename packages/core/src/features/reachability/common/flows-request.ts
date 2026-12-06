/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { compilePolicies } from "./evaluate";
import { computeFlows, computeMatrix } from "./flows";

import type { FlowGraph, FlowPod, Matrix } from "./flows";
import type { Labels, PodEndpoint, PolicyObjects, PortQuery } from "./model";

// What crosses to the worker that computes the matrix and the flows, and back: plain data only.

export type FlowsRequest = {
  readonly id: number;
  readonly objects: PolicyObjects;
  readonly namespaces: readonly (readonly [string, Labels])[];
  readonly port?: PortQuery;
} & (
  | { readonly task: "matrix"; readonly pods: readonly PodEndpoint[] }
  | { readonly task: "flows"; readonly pods: readonly FlowPod[]; readonly unrestricted: boolean }
);

export type FlowsResponse =
  | { readonly id: number; readonly task: "matrix"; readonly matrix: Matrix }
  | { readonly id: number; readonly task: "flows"; readonly graph: FlowGraph }
  | { readonly id: number; readonly error: string };

export const answerFlowsRequest = (request: FlowsRequest): FlowsResponse => {
  try {
    const set = compilePolicies(request.objects);
    const labels = new Map(request.namespaces);
    const context = { namespaceLabels: (name: string) => labels.get(name) };

    return request.task === "matrix"
      ? { id: request.id, task: "matrix", matrix: computeMatrix(set, request.pods, request.port, context) }
      : {
          id: request.id,
          task: "flows",
          graph: computeFlows(set, request.pods, { port: request.port, unrestricted: request.unrestricted }, context),
        };
  } catch (error) {
    return { id: request.id, error: error instanceof Error ? error.message : String(error) };
  }
};
