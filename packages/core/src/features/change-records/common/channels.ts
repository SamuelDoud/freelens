/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannel } from "@freelensapp/messaging";

import type { ChangeRecord, ChangeRecordFilter } from "./change-record";
import type { ChangeExportFormat } from "./export";
import type { ChainReport } from "./log-chain";

// The log of a cluster's changes is a file of the main process; a frame asks for what it needs.

export const appendChangeRecordChannel = getRequestChannel<
  { readonly clusterId: string; readonly record: ChangeRecord },
  void
>("change-records:append");

/** The newest records of a cluster, newest first. */
export const listChangeRecordsChannel = getRequestChannel<
  { readonly clusterId: string; readonly limit?: number },
  ChangeRecord[]
>("change-records:list");

/** Whether the hash chain of a cluster's log holds, and where it breaks. */
export const verifyChangeRecordsChannel = getRequestChannel<
  {
    readonly clusterId: string;
    /** Checks from the first line, not from where the last check stopped. */
    readonly fresh?: boolean;
  },
  ChainReport
>("change-records:verify");

/** Asks the user for a file and writes the records there; resolves with the file, or nothing when cancelled. */
export const exportChangeRecordsChannel = getRequestChannel<
  {
    readonly clusterId: string;
    readonly clusterName: string;
    readonly format: ChangeExportFormat;
    readonly filter?: ChangeRecordFilter;
  },
  { readonly file?: string; readonly count: number }
>("change-records:export");

/** The host name of this computer, which a lock names its holder by. */
export const getChangeHostChannel = getRequestChannel<void, string>("change-records:host");

/**
 * Whether a cluster id can name a log file: cluster ids are hashes, and nothing that could leave
 * the folder of the logs gets through.
 */
export const isLogClusterId = (clusterId: unknown): clusterId is string =>
  typeof clusterId === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(clusterId);

/** The user name the kubeconfig gives a cluster's context: who the changes are by, when the API server does not say. */
export const getKubeconfigUserChannel = getRequestChannel<{ readonly clusterId: string }, string | undefined>(
  "change-records:kubeconfig-user",
);
