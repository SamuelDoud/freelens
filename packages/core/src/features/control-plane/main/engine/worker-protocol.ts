/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ReducedSample, ReductionSpec } from "./reduction";

/** From the main thread to the parsing worker: a job is started, fed chunks of bytes, then ended or aborted. */
export type WorkerRequest =
  | { readonly type: "start"; readonly job: number; readonly specs: readonly ReductionSpec[] }
  | { readonly type: "chunk"; readonly job: number; readonly buffer: ArrayBuffer }
  | { readonly type: "end"; readonly job: number }
  | { readonly type: "abort"; readonly job: number };

export type WorkerReply =
  | { readonly type: "result"; readonly job: number; readonly sample: ReducedSample }
  | { readonly type: "error"; readonly job: number; readonly message: string };
