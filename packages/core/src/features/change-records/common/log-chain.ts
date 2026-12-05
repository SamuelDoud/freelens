/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** Whether the hash chain of a cluster's log on this computer holds. */
export interface ChainReport {
  readonly intact: boolean;
  /** The records that carry the hash of the line before them. */
  readonly chained: number;
  /** The records from before the log was chained. */
  readonly unchained: number;
  /** Lines that are not JSON, such as one a crash or a full disk cut: not records, and not a break. */
  readonly incomplete: number;
  /** Where the chain breaks, oldest first. */
  readonly breaks: readonly {
    readonly id: string;
    /** The line of the file the record is on, counting from 1. */
    readonly line: number;
    readonly startedAt?: string;
    readonly reason: string;
  }[];
}
