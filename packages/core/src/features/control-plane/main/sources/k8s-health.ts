/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { failedResult, requestTimeoutMs, totalOnly, unavailableFromStatus, unreachable } from "./source-runner";

import type { CatalogId } from "../../common/catalog";
import type { HealthMapping, SourceDefinition, Unavailable } from "../../common/provider";
import type { StatusCheck } from "../../common/summary";
import type { MetricResult, SourceContext, SourceResult, SourceRunner } from "./source-runner";

const checkLine = /^\[([+-])\]([^\s]+)\s*(.*)$/;

/**
 * The checks of `/readyz?verbose` or `/livez?verbose`. The text is meant for people, so a line
 * that does not read as a check is skipped; the HTTP status decides health whatever the lines say.
 */
export const parseHealthChecks = (text: string): StatusCheck[] =>
  text.split("\n").flatMap((line) => {
    const match = checkLine.exec(line.trim());

    if (!match) {
      return [];
    }

    const [, sign, name, rest] = match;
    const ok = sign === "+";
    const message = ok ? undefined : rest.replace(/^failed:?\s*/, "") || "failed";

    return [{ name, ok, ...(message ? { message } : {}) }];
  });

/** `/readyz?verbose` and `/livez?verbose`. A failing endpoint answers 500 with the same list. */
export class HealthSourceRunner implements SourceRunner {
  constructor(private readonly source: SourceDefinition) {}

  async run({ fetch, now, signal }: SourceContext): Promise<SourceResult> {
    const started = now();
    const metrics = new Map<CatalogId, MetricResult>();
    const missing = new Map<CatalogId, Unavailable>();
    let bytes = 0;
    let time = started;

    for (const [catalogId, mapping] of Object.entries(this.source.mappings) as [CatalogId, HealthMapping][]) {
      const path = `/${mapping.endpoint}?verbose`;

      try {
        const response = await fetch(path, { signal, timeoutMs: requestTimeoutMs });
        const text = await response.text();

        time = now();
        bytes += text.length;

        if (response.ok || response.status === 500) {
          const checks = parseHealthChecks(text);
          const ok = response.ok;

          metrics.set(catalogId, {
            values: totalOnly(ok ? 1 : 0),
            checks:
              checks.length > 0
                ? checks
                : [{ name: mapping.endpoint, ok, ...(ok ? {} : { message: text.trim().slice(0, 200) }) }],
          });
        } else {
          missing.set(catalogId, unavailableFromStatus(this.source, path, response.status, response.statusText, now()));
        }
      } catch (error) {
        missing.set(catalogId, unreachable(error, now()));
      }
    }

    if (metrics.size === 0) {
      return failedResult(
        started,
        now(),
        missing.values().next().value ?? unreachable("No health endpoint answered", now()),
      );
    }

    return { time, durationMs: now() - started, bytes, metrics, missing };
  }
}
