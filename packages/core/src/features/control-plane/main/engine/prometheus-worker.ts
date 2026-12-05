/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { TextDecoder } from "node:util";
import { parentPort } from "node:worker_threads";
import { PrometheusReducer } from "./prometheus-reducer";

import type { WorkerReply, WorkerRequest } from "./worker-protocol";

interface Job {
  readonly reducer: PrometheusReducer;
  readonly decoder: TextDecoder;
}

const jobs = new Map<number, Job>();

const reply = (message: WorkerReply) => parentPort!.postMessage(message);

parentPort!.on("message", (request: WorkerRequest) => {
  try {
    switch (request.type) {
      case "start":
        jobs.set(request.job, { reducer: new PrometheusReducer(request.specs), decoder: new TextDecoder() });
        break;
      case "chunk": {
        const job = jobs.get(request.job);

        job?.reducer.push(job.decoder.decode(new Uint8Array(request.buffer), { stream: true }));
        break;
      }
      case "end": {
        const job = jobs.get(request.job);

        if (job) {
          jobs.delete(request.job);
          job.reducer.push(job.decoder.decode());
          reply({ type: "result", job: request.job, sample: job.reducer.end() });
        }
        break;
      }
      case "abort":
        jobs.delete(request.job);
        break;
    }
  } catch (error) {
    jobs.delete(request.job);
    reply({ type: "error", job: request.job, message: String(error) });
  }
});
