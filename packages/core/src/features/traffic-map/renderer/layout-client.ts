/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import LayoutWorker from "./layout.worker?worker";

import type { LayoutLaneRequest, LayoutResult } from "./layout";

// One worker while a traffic map is open, ended when the last one closes, so that a closed map
// keeps nothing alive. Only the newest request of a caller matters: an older answer is dropped.

let worker: Worker | undefined;
let users = 0;
let nextId = 1;
const waiting = new Map<number, { resolve: (result: LayoutResult) => void; reject: (error: Error) => void }>();

const workerOf = () => {
  if (!worker) {
    worker = new LayoutWorker({ name: "traffic-map-layout" });
    worker.onmessage = (event: MessageEvent<LayoutResult>) => {
      waiting.get(event.data.id)?.resolve(event.data);
      waiting.delete(event.data.id);
    };
    worker.onerror = (event) => {
      for (const { reject } of waiting.values()) reject(new Error(event.message || "The layout failed."));
      waiting.clear();
      worker?.terminate();
      worker = undefined;
    };
  }

  return worker;
};

export const startLayouts = () => {
  users += 1;

  return () => {
    users -= 1;

    if (users === 0) {
      worker?.terminate();
      worker = undefined;

      for (const { reject } of waiting.values()) reject(new Error("The traffic map was closed."));
      waiting.clear();
    }
  };
};

export const requestLayout = (lanes: readonly LayoutLaneRequest[]) =>
  new Promise<LayoutResult>((resolve, reject) => {
    const id = nextId++;

    waiting.set(id, { resolve, reject });
    workerOf().postMessage({ id, lanes });
  });
