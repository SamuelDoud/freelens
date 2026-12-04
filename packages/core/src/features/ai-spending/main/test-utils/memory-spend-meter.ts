/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { defaultAiSpendingPreferences } from "../../common/preferences";
import { AiSpendMeter } from "../spend-meter";

import type { AiLedgerEntry } from "../../common/accounting";
import type { AiSpendingPreferences } from "../../common/preferences";
import type { AiBillingHint, AiSourceId } from "../../common/sources";
import type { AiSpendMeterDependencies } from "../spend-meter";

export interface MemorySpendMeter {
  readonly meter: AiSpendMeter;
  readonly ledger: AiLedgerEntry[];
  readonly notices: { text: string; level: "info" | "error" }[];
  preferences: AiSpendingPreferences;
  now: number;
  detected: Partial<Record<AiSourceId, AiBillingHint>>;
}

/** A spend meter with its ledger in memory, its clock and its settings in the test's hands. */
export function memorySpendMeter({
  preferences,
  entries = [],
  detected,
  now,
  ...dependencies
}: {
  preferences?: Partial<AiSpendingPreferences>;
  entries?: AiLedgerEntry[];
  detected?: Partial<Record<AiSourceId, AiBillingHint>>;
  now?: number;
} & Partial<Omit<AiSpendMeterDependencies, "preferences" | "detected" | "now">> = {}): MemorySpendMeter {
  const state: MemorySpendMeter = {
    meter: undefined as unknown as AiSpendMeter,
    ledger: [],
    notices: [],
    preferences: { ...defaultAiSpendingPreferences, ...preferences },
    now: now ?? Date.UTC(2026, 11, 4, 12),
    detected: detected ?? { claude: { kind: "subscription", detail: "test" } },
  };
  const loaded = [...entries];

  (state as { meter: AiSpendMeter }).meter = new AiSpendMeter({
    preferences: () => state.preferences,
    detected: (source) => state.detected[source],
    available: () => true,
    label: (source) => source,
    ledger: {
      load: async (since) => loaded.filter((entry) => entry.time >= since),
      append: async (entry) => {
        state.ledger.push(entry);
      },
    },
    now: () => state.now,
    notify: (text, level) => state.notices.push({ text, level }),
    publish: () => {},
    logWarn: () => {},
    ...dependencies,
  });

  return state;
}
