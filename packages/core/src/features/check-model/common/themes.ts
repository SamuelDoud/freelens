/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CheckSeverity, Finding, WorkloadRef } from "../../cluster-checks/common/finding";

/** A Warning Event as the check model reads it: what it says, about what, how often and when. */
export interface WarningEventSummary {
  readonly reason: string;
  readonly message: string;
  readonly namespace?: string;
  readonly object: { readonly kind: string; readonly name: string };
  readonly count: number;
  /** Epoch milliseconds */
  readonly lastSeen: number;
  readonly firstSeen?: number;
  readonly node?: string;
}

export interface ThemeExample {
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
  readonly message: string;
  readonly uid?: string;
  readonly selfLink?: string;
}

/**
 * Many findings or events that are one problem: the same check or reason, the same message once
 * names and numbers are taken out, in the same namespace and workload. 1,000 OOM kills of one
 * Deployment are one theme with a count and a few examples.
 */
export interface Theme {
  /** What identifies the theme from one run to the next */
  readonly signature: string;
  readonly source: "finding" | "event";
  /** The check's id, or the Event's reason */
  readonly check: string;
  readonly severity: CheckSeverity;
  /** The message with names and numbers taken out */
  readonly template: string;
  readonly namespace?: string;
  readonly workload?: WorkloadRef;
  /** Findings, or occurrences of the event */
  readonly count: number;
  /** Distinct objects */
  readonly objects: number;
  /** When it was last seen, epoch milliseconds: now for a finding, which holds while it lasts */
  readonly lastSeen: number;
  readonly examples: readonly ThemeExample[];
  /** The nodes the events name, most frequent first */
  readonly nodes?: readonly string[];
}

const examplesPerTheme = 3;
const memoLimit = 50_000;

const severityWeight: Record<CheckSeverity, number> = { critical: 9, warning: 3, info: 1 };

/** Applied in order: specific shapes before the numbers they contain. */
const normalisers: readonly [RegExp, string][] = [
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uid>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "<ip>"],
  [/\bsha256:[0-9a-f]{12,}\b/gi, "<digest>"],
  // A single quote inside a word is an apostrophe ("didn't"), not a quotation.
  [/"[^"]*"|(?<!\w)'[^'\n]*'(?!\w)|`[^`]*`/g, "<q>"],
  // Generated names: a ReplicaSet's or a pod's suffix, a hash.
  [/\b([a-z0-9]+(?:-[a-z0-9]+)*?)-[a-f0-9]{8,10}(?:-[a-z0-9]{5})?\b/g, "$1-<id>"],
  [/\b[0-9a-f]{12,}\b/gi, "<hash>"],
  [/\b\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/g, "<time>"],
  [/\b(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+\b/g, "<duration>"],
  // Not the digits of a name such as k8s or gpt5.
  [/(?<![A-Za-z])\d+(?:\.\d+)?/g, "<n>"],
  [/\s{2,}|[\t\n\r]/g, " "],
];

/**
 * A message as a template: the object's own name and namespace, quoted strings, addresses,
 * hashes, generated names and numbers taken out, so that the same problem of many objects reads
 * the same.
 */
export function messageTemplate(message: string, name?: string, namespace?: string): string {
  let template = message;

  if (name && name.length > 2) {
    template = template.split(name).join("<name>");
  }

  if (namespace && namespace.length > 2) {
    template = template.split(namespace).join("<ns>");
  }

  for (const [pattern, replacement] of normalisers) {
    template = template.replace(pattern, replacement);
  }

  return template.trim().slice(0, 300);
}

/**
 * Templates by message, kept between groupings so that a finding seen before costs a lookup.
 * Cleared, not evicted, when it grows past its limit: what is still current fills it again.
 */
export class TemplateMemo {
  private readonly templates = new Map<string, string>();

  of(message: string, name?: string, namespace?: string): string {
    const key = `${namespace ?? ""}\u0000${name ?? ""}\u0000${message}`;
    let template = this.templates.get(key);

    if (template === undefined) {
      if (this.templates.size >= memoLimit) {
        this.templates.clear();
      }

      template = messageTemplate(message, name, namespace);
      this.templates.set(key, template);
    }

    return template;
  }
}

/** The workload a pod named by an Event belongs to, guessed from its generated name. */
export const workloadOfPodName = (name: string): WorkloadRef | undefined => {
  const deployment = /^(.+)-[a-f0-9]{8,10}-[a-z0-9]{5}$/.exec(name);

  if (deployment) {
    return { kind: "Deployment", name: deployment[1] };
  }

  const owned = /^(.+)-(?:\d+|[a-z0-9]{5})$/.exec(name);

  return owned ? { kind: "Workload", name: owned[1] } : undefined;
};

interface ThemeBuilder {
  signature: string;
  source: Theme["source"];
  check: string;
  severity: CheckSeverity;
  template: string;
  namespace?: string;
  workload?: WorkloadRef;
  count: number;
  objectKeys: Set<string>;
  lastSeen: number;
  examples: ThemeExample[];
  nodes?: Map<string, number>;
}

const severityOrder: Record<CheckSeverity, number> = { critical: 2, warning: 1, info: 0 };

const signatureOf = (
  source: Theme["source"],
  check: string,
  template: string,
  namespace: string | undefined,
  workload: WorkloadRef | undefined,
) => [source, check, namespace ?? "", workload ? `${workload.kind}/${workload.name}` : "", template].join("|");

/** The signature of the theme a finding belongs to, as `groupThemes` makes it. */
export const findingSignature = (finding: Finding, memo: TemplateMemo) =>
  signatureOf(
    "finding",
    finding.checkId,
    memo.of(finding.message, finding.name, finding.namespace),
    finding.namespace,
    finding.owner,
  );

function* groupThemesInSteps(
  findings: readonly Finding[],
  events: readonly WarningEventSummary[],
  now: number,
  memo: TemplateMemo,
  sliceSize: number,
): Generator<void, Theme[]> {
  const builders = new Map<string, ThemeBuilder>();
  const add = (
    source: Theme["source"],
    check: string,
    severity: CheckSeverity,
    template: string,
    namespace: string | undefined,
    workload: WorkloadRef | undefined,
    count: number,
    objectKey: string,
    lastSeen: number,
    example: () => ThemeExample,
    node?: string,
  ) => {
    const signature = signatureOf(source, check, template, namespace, workload);
    let builder = builders.get(signature);

    if (!builder) {
      builder = {
        signature,
        source,
        check,
        severity,
        template,
        namespace,
        workload,
        count: 0,
        objectKeys: new Set(),
        lastSeen,
        examples: [],
      };
      builders.set(signature, builder);
    }

    builder.count += count;
    builder.objectKeys.add(objectKey);
    builder.lastSeen = Math.max(builder.lastSeen, lastSeen);

    if (severityOrder[severity] > severityOrder[builder.severity]) {
      builder.severity = severity;
    }

    if (builder.examples.length < examplesPerTheme) {
      builder.examples.push(example());
    }

    if (node) {
      builder.nodes ??= new Map();
      builder.nodes.set(node, (builder.nodes.get(node) ?? 0) + count);
    }
  };

  for (const [index, finding] of findings.entries()) {
    if (index > 0 && index % sliceSize === 0) yield;

    add(
      "finding",
      finding.checkId,
      finding.severity,
      memo.of(finding.message, finding.name, finding.namespace),
      finding.namespace,
      finding.owner,
      1,
      finding.uid,
      now,
      () => ({
        kind: finding.kind,
        namespace: finding.namespace,
        name: finding.name,
        message: finding.message,
        uid: finding.uid,
        selfLink: finding.selfLink,
      }),
    );
  }

  for (const [index, event] of events.entries()) {
    if (index > 0 && index % sliceSize === 0) yield;

    const workload = event.object.kind === "Pod" ? workloadOfPodName(event.object.name) : undefined;

    add(
      "event",
      event.reason,
      "warning",
      memo.of(event.message, event.object.name, event.namespace),
      event.namespace,
      workload ?? { kind: event.object.kind, name: event.object.name },
      Math.max(1, event.count),
      `${event.object.kind}/${event.namespace ?? ""}/${event.object.name}`,
      event.lastSeen,
      () => ({ kind: event.object.kind, namespace: event.namespace, name: event.object.name, message: event.message }),
      event.node,
    );
  }

  return [...builders.values()].map(
    ({ objectKeys, nodes, ...builder }): Theme => ({
      ...builder,
      objects: objectKeys.size,
      ...(nodes
        ? {
            nodes: [...nodes]
              .sort((left, right) => right[1] - left[1])
              .slice(0, 3)
              .map(([node]) => node),
          }
        : {}),
    }),
  );
}

/**
 * Groups findings and Warning Events into themes, in one pass over each, without keeping the
 * objects: a theme holds counts and at most three examples, however many objects it covers.
 */
export function groupThemes(
  findings: readonly Finding[],
  events: readonly WarningEventSummary[],
  now: number,
  memo = new TemplateMemo(),
): Theme[] {
  const steps = groupThemesInSteps(findings, events, now, memo, Number.MAX_SAFE_INTEGER);
  let step = steps.next();

  while (!step.done) step = steps.next();

  return step.value;
}

/** How many findings or events are grouped before the window gets a turn. */
export const groupingSliceSize = 2000;

/**
 * `groupThemes` a slice at a time, giving the window a turn between slices, so that a cluster
 * with a hundred thousand findings never freezes it.
 */
export async function groupThemesSliced(
  findings: readonly Finding[],
  events: readonly WarningEventSummary[],
  now: number,
  memo: TemplateMemo,
  yieldToWindow: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<Theme[]> {
  const steps = groupThemesInSteps(findings, events, now, memo, groupingSliceSize);
  let step = steps.next();

  while (!step.done) {
    await yieldToWindow();
    step = steps.next();
  }

  return step.value;
}

const hourMs = 3_600_000;

/** How much a theme matters now: severity × count × recency, the count on a log scale. */
export function themeScore(theme: Theme, now: number): number {
  const age = Math.max(0, now - theme.lastSeen);
  const recency = age <= hourMs ? 1 : age <= 24 * hourMs ? 0.5 : 0.2;

  return severityWeight[theme.severity] * Math.log2(1 + theme.count) * recency;
}

export const rankThemes = (themes: readonly Theme[], now: number): Theme[] =>
  [...themes].sort(
    (left, right) => themeScore(right, now) - themeScore(left, now) || left.signature.localeCompare(right.signature),
  );

/** A count's bucket: 1, 2–3, 4–7, 8–15, … A theme is analysed again when its count moves to another. */
export const countBucket = (count: number) => Math.floor(Math.log2(Math.max(1, count)));

/** What the check model remembers of a theme it analysed, to tell a material change. */
export interface ThemeMark {
  readonly bucket: number;
  readonly severity: CheckSeverity;
}

export const markOf = (theme: Theme): ThemeMark => ({ bucket: countBucket(theme.count), severity: theme.severity });

/** Whether a theme is worth analysing again: new, its count in another bucket, or another severity. */
export const changedMaterially = (theme: Theme, previous: ThemeMark | undefined) =>
  !previous || previous.bucket !== countBucket(theme.count) || previous.severity !== theme.severity;

/** The long tail, after the top themes: how many themes and occurrences each check or reason has. */
export function summariseTail(themes: readonly Theme[]): { check: string; themes: number; count: number }[] {
  const byCheck = new Map<string, { check: string; themes: number; count: number }>();

  for (const theme of themes) {
    const entry = byCheck.get(theme.check) ?? { check: theme.check, themes: 0, count: 0 };

    entry.themes += 1;
    entry.count += theme.count;
    byCheck.set(theme.check, entry);
  }

  return [...byCheck.values()].sort((left, right) => right.count - left.count);
}
