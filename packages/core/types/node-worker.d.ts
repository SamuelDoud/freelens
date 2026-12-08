/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// electron-vite bundles a module imported with `?nodeWorker` as a worker thread of the main
// process, and gives a function that starts it.
declare module "*?nodeWorker" {
  import type { Worker, WorkerOptions } from "node:worker_threads";

  export default function createWorker(options?: WorkerOptions): Worker;
}
