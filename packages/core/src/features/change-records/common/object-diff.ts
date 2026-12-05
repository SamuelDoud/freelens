/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { dump } from "js-yaml";

type RawObject = Record<string, any>;

const lastAppliedAnnotation = "kubectl.kubernetes.io/last-applied-configuration";

/** The fields every write changes or that only the server keeps: they would hide what changed. */
const withoutNoise = (object: RawObject | undefined): RawObject | undefined => {
  if (!object || typeof object !== "object") {
    return undefined;
  }

  const copy: RawObject = structuredClone(object);

  if (copy.metadata && typeof copy.metadata === "object") {
    delete copy.metadata.managedFields;
    delete copy.metadata.resourceVersion;
    delete copy.metadata.generation;
    // Some clients keep it, the API server no longer sends it.
    delete copy.metadata.selfLink;
  }

  return copy;
};

// An object without an apiVersion (a subresource's answer) counts: redacting too much is harmless.
const isSecret = (object: RawObject | undefined) =>
  object?.kind === "Secret" && (object.apiVersion === undefined || object.apiVersion === "v1");

/**
 * Replaces the values of a Secret's data by a mark, before and after alike, so that a diff says
 * which keys changed without showing what they hold. The mark of a key differs between the two only
 * when its value changed.
 */
export const redactSecretPair = (
  before: RawObject | undefined,
  after: RawObject | undefined,
): [RawObject | undefined, RawObject | undefined] => {
  if (!isSecret(before) && !isSecret(after)) {
    return [before, after];
  }

  const redact = (object: RawObject | undefined, other: RawObject | undefined, side: "before" | "after") => {
    if (!object) {
      return object;
    }

    const copy: RawObject = structuredClone(object);

    for (const field of ["data", "stringData"]) {
      const values = copy[field];

      if (values && typeof values === "object") {
        copy[field] = Object.fromEntries(
          Object.entries(values as Record<string, unknown>).map(([key, value]) => {
            const otherValue = other?.[field]?.[key];
            const changed = other !== undefined && otherValue !== undefined && otherValue !== value;

            return [key, changed ? `<redacted, ${side === "before" ? "old" : "new"} value>` : "<redacted>"];
          }),
        );
      }
    }

    if (copy.metadata?.annotations?.[lastAppliedAnnotation]) {
      const otherApplied = other?.metadata?.annotations?.[lastAppliedAnnotation];

      copy.metadata.annotations[lastAppliedAnnotation] =
        otherApplied !== undefined && otherApplied !== object.metadata.annotations[lastAppliedAnnotation]
          ? `<redacted, ${side === "before" ? "old" : "new"} value>`
          : "<redacted>";
    }

    return copy;
  };

  return [redact(before, after, "before"), redact(after, before, "after")];
};

// Sorted keys: two copies of an object from different sources compare by content, not key order.
const toLines = (object: RawObject | undefined) =>
  object === undefined ? [] : dump(object, { lineWidth: -1, noRefs: true, sortKeys: true }).trimEnd().split("\n");

type Edit = { readonly kind: " " | "-" | "+"; readonly line: string };

// Beyond this many cells the table of the longest common subsequence would cost too much memory;
// the diff then shows the lines that differ around the common start and end only.
const maxCells = 4_000_000;

const lineEdits = (before: readonly string[], after: readonly string[]): Edit[] => {
  let start = 0;

  while (start < before.length && start < after.length && before[start] === after[start]) {
    start++;
  }

  let endBefore = before.length;
  let endAfter = after.length;

  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }

  const head: Edit[] = before.slice(0, start).map((line) => ({ kind: " ", line }));
  const tail: Edit[] = before.slice(endBefore).map((line) => ({ kind: " ", line }));
  const left = before.slice(start, endBefore);
  const right = after.slice(start, endAfter);
  const middle: Edit[] = [];

  // Loops, not `push(...lines)`: a spread of a hundred thousand lines overflows the call stack.
  const pushEdits = (kind: Edit["kind"], lines: readonly string[], from = 0) => {
    for (let index = from; index < lines.length; index++) {
      middle.push({ kind, line: lines[index] });
    }
  };

  if ((left.length + 1) * (right.length + 1) > maxCells) {
    pushEdits("-", left);
    pushEdits("+", right);
  } else {
    // lengths[i][j]: the longest common subsequence of left[i..] and right[j..].
    const width = right.length + 1;
    const lengths = new Uint32Array((left.length + 1) * width);

    for (let i = left.length - 1; i >= 0; i--) {
      for (let j = right.length - 1; j >= 0; j--) {
        lengths[i * width + j] =
          left[i] === right[j]
            ? lengths[(i + 1) * width + j + 1] + 1
            : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }

    let i = 0;
    let j = 0;

    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) {
        middle.push({ kind: " ", line: left[i] });
        i++;
        j++;
      } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
        middle.push({ kind: "-", line: left[i++] });
      } else {
        middle.push({ kind: "+", line: right[j++] });
      }
    }

    pushEdits("-", left, i);
    pushEdits("+", right, j);
  }

  return [...head, ...middle, ...tail];
};

/** A diff longer than this many lines is cut: nobody reads it, and the record would not hold it. */
export const maxDiffLines = 5_000;

/** A unified diff of two texts split in lines, with this many lines of context around a change. */
export const unifiedLineDiff = (before: readonly string[], after: readonly string[], context = 3): string => {
  const edits = lineEdits(before, after);
  const changed = edits.map((edit, index) => (edit.kind === " " ? -1 : index)).filter((index) => index >= 0);

  if (changed.length === 0) {
    return "";
  }

  // Groups changes whose context touches into one hunk.
  const hunks: [number, number][] = [];

  for (const index of changed) {
    const from = Math.max(0, index - context);
    const to = Math.min(edits.length - 1, index + context);
    const last = hunks.at(-1);

    if (last && from <= last[1] + 1) {
      last[1] = to;
    } else {
      hunks.push([from, to]);
    }
  }

  const lines: string[] = [];
  // Lines of `before` and `after` that come before edits[scanned]: the start of the next hunk.
  let scanned = 0;
  let beforeSeen = 0;
  let afterSeen = 0;
  let unshownChanges = changed.length;

  for (const [from, hunkEnd] of hunks) {
    // The header takes a line; a hunk that does not fit is shown as far as it does.
    const to = Math.min(hunkEnd, from + (maxDiffLines - lines.length - 1) - 1);

    if (to < from) {
      break;
    }

    for (; scanned < from; scanned++) {
      if (edits[scanned].kind !== "+") beforeSeen++;
      if (edits[scanned].kind !== "-") afterSeen++;
    }

    let beforeCount = 0;
    let afterCount = 0;

    for (let index = from; index <= to; index++) {
      if (edits[index].kind !== "+") beforeCount++;
      if (edits[index].kind !== "-") afterCount++;
    }

    lines.push(`@@ -${beforeSeen + 1},${beforeCount} +${afterSeen + 1},${afterCount} @@`);

    for (let index = from; index <= to; index++) {
      lines.push(`${edits[index].kind}${edits[index].line}`);

      if (edits[index].kind !== " ") unshownChanges--;
    }
  }

  if (unshownChanges > 0) {
    lines.push(`… (the diff is cut: ${unshownChanges} more changed line${unshownChanges === 1 ? "" : "s"})`);
  }

  return lines.join("\n");
};

/**
 * What a change does to an object, as a unified diff of its YAML: undefined before for an object
 * that is created, undefined after for one that is deleted. A Secret's values never show.
 */
export const objectDiff = (before: RawObject | undefined, after: RawObject | undefined): string => {
  const [redactedBefore, redactedAfter] = redactSecretPair(withoutNoise(before), withoutNoise(after));

  return unifiedLineDiff(toLines(redactedBefore), toLines(redactedAfter));
};
