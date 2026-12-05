/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { dimensionKey } from "../engine/reduction";
import { failedResult, requestTimeoutMs, unavailableFromStatus, unreachable } from "./source-runner";

import type { CatalogId } from "../../common/catalog";
import type { ApfDumpMapping, SourceDefinition, Unavailable } from "../../common/provider";
import type { DerivedPoint } from "../engine/derive";
import type { MetricResult, SourceContext, SourceResult, SourceRunner } from "./source-runner";

type Rows = Map<string, Record<string, number>>;

/** The CSV of `dump_priority_levels`: a header, then one row per priority level. */
export const parseApfDump = (text: string): Rows => {
  const [header, ...lines] = text.split("\n").filter((line) => line.trim());
  const columns = (header ?? "").split(",").map((column) => column.trim());
  const rows: Rows = new Map();

  for (const line of lines) {
    const cells = line.split(",").map((cell) => cell.trim());
    const level = cells[0];

    if (!level) continue;

    rows.set(level, Object.fromEntries(columns.slice(1).map((column, index) => [column, Number(cells[index + 1])])));
  }

  return rows;
};

/** The flow-control debug dump: a fallback for API servers whose metrics lack flow control. */
export class ApfDumpSourceRunner implements SourceRunner {
  private previous: { time: number; rows: Rows } | undefined;

  constructor(private readonly source: SourceDefinition) {}

  async run({ fetch, now, signal }: SourceContext): Promise<SourceResult> {
    const path = this.source.path!;
    const started = now();
    let text: string;
    let time: number;

    try {
      const response = await fetch(path, { signal, timeoutMs: requestTimeoutMs });

      time = now();

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});

        return failedResult(
          started,
          now(),
          unavailableFromStatus(this.source, path, response.status, response.statusText, now()),
        );
      }

      text = await response.text();
    } catch (error) {
      return failedResult(started, now(), unreachable(error, now()));
    }

    const rows = parseApfDump(text);
    const previous = this.previous;
    const metrics = new Map<CatalogId, MetricResult>();
    const missing = new Map<CatalogId, Unavailable>();

    for (const [catalogId, mapping] of Object.entries(this.source.mappings) as [CatalogId, ApfDumpMapping][]) {
      if (mapping.derive === "rate" && !previous) {
        missing.set(catalogId, { reason: "sampling", message: "A rate needs a second sample." });
        continue;
      }

      const values = new Map<string, DerivedPoint>();
      let total = 0;

      for (const [level, row] of rows) {
        const current = row[mapping.column];
        const before = previous?.rows.get(level)?.[mapping.column];
        const value =
          mapping.derive === "gauge"
            ? current
            : before !== undefined && current >= before
              ? (current - before) / ((time - previous!.time) / 1000)
              : Number.NaN;

        if (Number.isFinite(value)) {
          values.set(dimensionKey({ priorityLevel: level }), { dimensions: { priorityLevel: level }, value });
          total += value;
        }
      }

      values.set("", { dimensions: {}, value: total });
      metrics.set(catalogId, { values });
    }

    this.previous = { time, rows };

    return { time, durationMs: now() - started, bytes: text.length, metrics, missing };
  }
}
