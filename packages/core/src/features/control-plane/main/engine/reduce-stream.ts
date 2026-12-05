/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { PrometheusReducer } from "./prometheus-reducer";
import type { Worker } from "node:worker_threads";

import type { ReducedSample, ReductionSpec } from "./reduction";
import type { WorkerReply, WorkerRequest } from "./worker-protocol";

export interface ReduceOptions {
  /** Past this many bytes of decoded text the response is given up on. */
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

/** Reduces a response body of Prometheus text to the families of the specs. */
export type ReduceStream = (
  specs: readonly ReductionSpec[],
  body: ReadableStream<Uint8Array>,
  options: ReduceOptions,
) => Promise<ReducedSample>;

export class ResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The response is larger than ${Math.round(maxBytes / 1024 / 1024)} MiB`);
  }
}

/** Feeds the chunks of a body to `onChunk`, counting bytes; stops at the limit or the signal. */
const readChunks = async (
  body: ReadableStream<Uint8Array>,
  { maxBytes, signal }: ReduceOptions,
  onChunk: (chunk: Uint8Array) => void,
) => {
  const reader = body.getReader();
  let bytes = 0;

  try {
    for (;;) {
      signal?.throwIfAborted();

      const { done, value } = await reader.read();

      if (done) {
        return;
      }

      bytes += value.byteLength;

      if (bytes > maxBytes) {
        throw new ResponseTooLargeError(maxBytes);
      }

      onChunk(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
};

/** In this thread: for tests, and as the fallback when no worker can be started. */
export const reduceStreamInProcess: ReduceStream = async (specs, body, options) => {
  const reducer = new PrometheusReducer(specs);
  const decoder = new TextDecoder();

  await readChunks(body, options, (chunk) => reducer.push(decoder.decode(chunk, { stream: true })));
  reducer.push(decoder.decode());

  return reducer.end();
};

/**
 * Parses in one worker thread, started on first use and stopped after `idleMs` without a job, so
 * a closed page leaves no thread behind. Chunks are handed over as they arrive, so the main
 * thread holds no copy of the text.
 */
export const createWorkerReducer = (createWorker: () => Worker, idleMs: number): ReduceStream => {
  let worker: Worker | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let nextJob = 1;
  const pending = new Map<number, { resolve: (sample: ReducedSample) => void; reject: (error: Error) => void }>();

  const settle = (job: number) => {
    const entry = pending.get(job);

    pending.delete(job);

    if (pending.size === 0) {
      idleTimer = setTimeout(() => {
        worker?.terminate().catch(() => {});
        worker = undefined;
      }, idleMs);
      idleTimer.unref?.();
    }

    return entry;
  };

  const ensureWorker = () => {
    clearTimeout(idleTimer);

    if (!worker) {
      const started = createWorker();

      started.on("message", (message: WorkerReply) => {
        const entry = settle(message.job);

        if (message.type === "result") {
          entry?.resolve(message.sample);
        } else {
          entry?.reject(new Error(message.message));
        }
      });
      started.on("error", (error) => {
        if (worker === started) worker = undefined;

        for (const job of [...pending.keys()]) settle(job)?.reject(error);
      });
      started.on("exit", () => {
        if (worker === started) worker = undefined;

        for (const job of [...pending.keys()]) settle(job)?.reject(new Error("The parsing worker exited"));
      });
      started.unref();
      worker = started;
    }

    return worker;
  };

  return async (specs, body, options) => {
    const thread = ensureWorker();
    const job = nextJob++;
    const post = (request: WorkerRequest, transfer?: ArrayBuffer[]) => thread.postMessage(request, transfer);
    const result = new Promise<ReducedSample>((resolve, reject) => pending.set(job, { resolve, reject }));

    // Rejections are taken over below; keep an early worker failure from going unhandled meanwhile.
    result.catch(() => {});
    post({ type: "start", job, specs });

    try {
      await readChunks(body, options, (chunk) => {
        // A chunk may be a view of a buffer the stream still uses, so a copy is handed over.
        const buffer = chunk.slice().buffer as ArrayBuffer;

        post({ type: "chunk", job, buffer }, [buffer]);
      });
    } catch (error) {
      post({ type: "abort", job });
      settle(job);
      throw error;
    }

    post({ type: "end", job });

    return result;
  };
};
