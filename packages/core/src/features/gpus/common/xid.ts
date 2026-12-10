/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CheckSeverity } from "../../cluster-checks/common/finding";

/**
 * What NVIDIA's XID catalog says of the codes that matter most. A hardware or driver fault needs
 * the node drained and the GPU reset or replaced; an application fault is the program's own.
 */
const knownXids: Record<number, { readonly severity: CheckSeverity; readonly meaning: string }> = {
  13: { severity: "info", meaning: "graphics engine exception, usually the application" },
  31: { severity: "info", meaning: "GPU memory page fault, usually the application" },
  43: { severity: "info", meaning: "GPU stopped processing, usually the application" },
  45: { severity: "info", meaning: "preemptive cleanup after another fault" },
  48: { severity: "critical", meaning: "double-bit ECC error" },
  61: { severity: "warning", meaning: "internal micro-controller breakpoint" },
  62: { severity: "warning", meaning: "internal micro-controller halt" },
  63: { severity: "critical", meaning: "ECC page retirement or row remapping" },
  64: { severity: "critical", meaning: "ECC page retirement or row remapper recording failure" },
  74: { severity: "critical", meaning: "NVLink error" },
  79: { severity: "critical", meaning: "GPU has fallen off the bus" },
  92: { severity: "critical", meaning: "high single-bit ECC error rate" },
  94: { severity: "critical", meaning: "contained ECC error" },
  95: { severity: "critical", meaning: "uncontained ECC error" },
  119: { severity: "critical", meaning: "GSP RPC timeout" },
  120: { severity: "critical", meaning: "GSP error" },
  140: { severity: "critical", meaning: "unrecovered ECC error" },
};

export const xidSeverity = (xid: number): CheckSeverity => knownXids[xid]?.severity ?? "warning";

export const xidMeaning = (xid: number): string | undefined => knownXids[xid]?.meaning;

export const xidText = (xid: number): string => {
  const meaning = xidMeaning(xid);

  return meaning ? `XID ${xid} (${meaning})` : `XID ${xid}`;
};
