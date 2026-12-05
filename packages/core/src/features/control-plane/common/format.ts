/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalogEntry } from "./catalog";

import type { CatalogEntry, CatalogId, MetricKind, MetricUnit } from "./catalog";
import type { UnavailableReason } from "./provider";

const significant = (value: number, digits = 3) => {
  if (value === 0) return "0";

  const abs = Math.abs(value);

  if (abs >= 1000) return Math.round(value).toLocaleString("en-US");

  return Number(value.toPrecision(digits)).toString();
};

const bytes = (value: number) => {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let scaled = value;
  let unit = 0;

  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }

  return `${significant(scaled)} ${units[unit]}`;
};

const seconds = (value: number) => {
  if (value < 1) return `${significant(value * 1000)} ms`;

  return `${significant(value)} s`;
};

/** A value in its unit, for people: "84 ms", "1.2 GiB", "0.02%", "52.1 req/s". */
export const formatValue = (value: number, unit: MetricUnit, kind?: MetricKind): string => {
  if (!Number.isFinite(value)) return "–";

  if (kind === "ratio") return `${significant(value * 100, 2)}%`;

  switch (unit) {
    case "bytes":
      return bytes(value);
    case "s":
      return seconds(value);
    case "percent":
      return `${significant(value, 2)}%`;
    case "":
      return significant(value);
    default:
      return `${significant(value)} ${unit}`;
  }
};

export const formatMetric = (id: CatalogId, value: number): string => {
  const entry: CatalogEntry = catalogEntry(id);

  return formatValue(value, entry.unit, entry.kind);
};

/** The reasons as a few words, for a card's heading and the AI tool's text. */
export const reasonTitles: Record<UnavailableReason, string> = {
  "not-exposed": "Not exposed",
  forbidden: "Not allowed",
  "not-enabled": "Not turned on",
  version: "Needs a newer version",
  "no-credentials": "No cloud credentials",
  "credentials-expired": "Credentials expired",
  "cloud-denied": "Refused by the cloud",
  "identity-mismatch": "Different cluster",
  "switched-off": "Switched off",
  unreachable: "Unreachable",
  sampling: "Sampling",
};

/** "13:02" in UTC, for the AI tool's text, which must not depend on the user's time zone. */
export const utcTime = (time: number): string => new Date(time).toISOString().slice(11, 16);
