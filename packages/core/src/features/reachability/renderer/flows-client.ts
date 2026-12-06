/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import FlowsWorker from "./flows.worker?worker";

import type { FlowsRequest, FlowsResponse } from "../common/flows-request";

// One worker while the reachability page is open, ended when it closes, so that a closed page keeps
// nothing alive. A request still running when a newer one comes is answered, and its caller drops it.

type Request = FlowsRequest extends infer T ? (T extends unknown ? Omit<T, "id"> : never) : never;

let worker: Worker | undefined;
let users = 0;
let nextId = 1;
const waiting = new Map<number, { resolve: (response: FlowsResponse) => void; reject: (error: Error) => void }>();

const rejectAll = (message: string) => {
  for (const { reject } of waiting.values()) reject(new Error(message));
  waiting.clear();
};

const workerOf = () => {
  if (!worker) {
    worker = new FlowsWorker({ name: "reachability-flows" });
    worker.onmessage = (event: MessageEvent<FlowsResponse>) => {
      waiting.get(event.data.id)?.resolve(event.data);
      waiting.delete(event.data.id);
    };
    worker.onerror = (event) => {
      rejectAll(event.message || "The computation failed.");
      worker?.terminate();
      worker = undefined;
    };
  }

  return worker;
};

export const startFlows = () => {
  users += 1;

  return () => {
    users -= 1;

    if (users === 0) {
      worker?.terminate();
      worker = undefined;
      rejectAll("The reachability page was closed.");
    }
  };
};

export const requestFlows = (request: Request) =>
  new Promise<FlowsResponse>((resolve, reject) => {
    const id = nextId++;

    waiting.set(id, { resolve, reject });
    workerOf().postMessage({ ...request, id });
  });
