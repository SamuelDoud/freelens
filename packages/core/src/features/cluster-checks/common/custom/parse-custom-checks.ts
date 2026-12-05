/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import * as yaml from "js-yaml";
import { checkSeverities } from "../finding";
import { compileExpression, firstLine } from "./cel";
import { customCheckApiVersion, customCheckKind } from "./custom-check";

import type { CheckSeverity } from "../finding";
import type { CustomCheckSpec, ResourceRef } from "./custom-check";

export interface ParsedCustomChecks {
  readonly checks: CustomCheckSpec[];
  /** What is wrong, each naming its document and field; empty when every check is valid. */
  readonly problems: string[];
}

/** The most text of one source that is parsed: a ConfigMap shared in a cluster, which anyone may write, is small. */
export const sharedTextLimitBytes = 64 * 1024;
export const localTextLimitBytes = 1024 * 1024;
export const maxChecksPerSource = 50;

const namePattern = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const specFields = new Set([
  "title",
  "severity",
  "remedy",
  "resources",
  "related",
  "match",
  "problem",
  "problems",
  "message",
  "messageExpression",
]);
const expressionFields = ["match", "problem", "problems", "messageExpression"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The rest of a CEL parse error: the line with a caret under the place. */
const errorDetail = (error: unknown) =>
  String(error instanceof Error ? error.message : error)
    .split("\n")
    .slice(1)
    .filter((line) => line.trim())
    .join("\n");

const parseRefs = (value: unknown, where: string, problems: string[]): ResourceRef[] => {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    problems.push(
      `${where} must be a list of kinds, such as [Deployment] or [{kind: Certificate, apiVersion: cert-manager.io/v1}]`,
    );

    return [];
  }

  return value.flatMap((item, index): ResourceRef[] => {
    if (typeof item === "string" && /^[A-Z][A-Za-z0-9]*$/.test(item)) {
      return [{ kind: item }];
    }

    if (isRecord(item) && typeof item.kind === "string" && /^[A-Z][A-Za-z0-9]*$/.test(item.kind)) {
      const unknown = Object.keys(item).filter((key) => key !== "kind" && key !== "apiVersion");

      if (unknown.length) {
        problems.push(`${where}[${index}] has unknown fields: ${unknown.join(", ")}`);
      }

      if (
        item.apiVersion !== undefined &&
        (typeof item.apiVersion !== "string" || !/^([a-z0-9.-]+\/)?v[0-9a-z]+$/.test(item.apiVersion))
      ) {
        problems.push(`${where}[${index}].apiVersion must look like "v1" or "apps/v1"`);

        return [{ kind: item.kind }];
      }

      return [{ kind: item.kind, apiVersion: item.apiVersion as string | undefined }];
    }

    problems.push(`${where}[${index}] must be a kind in PascalCase, such as Deployment`);

    return [];
  });
};

const parseDocument = (document: unknown, where: string, problems: string[]): CustomCheckSpec | undefined => {
  if (!isRecord(document)) {
    problems.push(`${where}: a check is a mapping with apiVersion, kind, metadata and spec`);

    return undefined;
  }

  if (document.apiVersion !== customCheckApiVersion || document.kind !== customCheckKind) {
    problems.push(`${where}: apiVersion must be ${customCheckApiVersion} and kind must be ${customCheckKind}`);

    return undefined;
  }

  const name = isRecord(document.metadata) ? document.metadata.name : undefined;

  if (typeof name !== "string" || !namePattern.test(name)) {
    problems.push(`${where}: metadata.name must be lowercase letters, digits and "-", such as no-latest-images`);

    return undefined;
  }

  const at = `check ${name}`;
  const spec = document.spec;

  if (!isRecord(spec)) {
    problems.push(`${at}: spec is missing`);

    return undefined;
  }

  const count = problems.length;
  const unknown = Object.keys(spec).filter((key) => !specFields.has(key));

  if (unknown.length) {
    problems.push(
      `${at}: spec has unknown fields: ${unknown.join(", ")}; the fields are ${[...specFields].join(", ")}`,
    );
  }

  for (const field of ["title", "remedy"] as const) {
    if (typeof spec[field] !== "string" || !spec[field].trim()) {
      problems.push(`${at}: spec.${field} must be a non-empty string`);
    }
  }

  if (!checkSeverities.includes(spec.severity as CheckSeverity)) {
    problems.push(`${at}: spec.severity must be one of ${checkSeverities.join(", ")}`);
  }

  const resources = parseRefs(spec.resources, `${at}: spec.resources`, problems);
  const related = parseRefs(spec.related, `${at}: spec.related`, problems);

  if (resources.length === 0 && spec.resources !== undefined && Array.isArray(spec.resources)) {
    problems.push(`${at}: spec.resources must name at least one kind`);
  } else if (spec.resources === undefined) {
    problems.push(`${at}: spec.resources is missing: the kinds of objects the check looks at`);
  }

  if ((spec.problem === undefined) === (spec.problems === undefined)) {
    problems.push(
      `${at}: spec needs exactly one of problem (a CEL expression, true when the object has the problem) or problems (a CEL expression giving a list of messages, one finding each)`,
    );
  }

  if (spec.problems !== undefined && (spec.message !== undefined || spec.messageExpression !== undefined)) {
    problems.push(`${at}: with problems, each message comes from the list: leave out message and messageExpression`);
  }

  if (spec.message !== undefined && spec.messageExpression !== undefined) {
    problems.push(`${at}: spec needs at most one of message (plain text) or messageExpression (CEL giving a string)`);
  }

  if (spec.message !== undefined && typeof spec.message !== "string") {
    problems.push(`${at}: spec.message must be a string`);
  }

  for (const field of expressionFields) {
    const expression = spec[field];

    if (expression === undefined) {
      continue;
    }

    if (typeof expression !== "string" || !expression.trim()) {
      problems.push(`${at}: spec.${field} must be a CEL expression in a string`);
      continue;
    }

    try {
      compileExpression(expression);
    } catch (error) {
      const detail = errorDetail(error);

      problems.push(`${at}: spec.${field} is not valid CEL: ${firstLine(error)}${detail ? `\n${detail}` : ""}`);
    }
  }

  if (problems.length > count) {
    return undefined;
  }

  return {
    name,
    title: (spec.title as string).trim(),
    severity: spec.severity as CheckSeverity,
    remedy: (spec.remedy as string).trim(),
    resources,
    related,
    match: spec.match as string | undefined,
    problem: spec.problem as string | undefined,
    problems: spec.problems as string | undefined,
    message: spec.message as string | undefined,
    messageExpression: spec.messageExpression as string | undefined,
  };
};

/**
 * The checks of a YAML text: one check per document, or a List of them. Every problem is reported,
 * not only the first, so that one round of fixes can address them all.
 */
export const parseCustomChecks = (
  text: string,
  { maxBytes = localTextLimitBytes }: { maxBytes?: number } = {},
): ParsedCustomChecks => {
  const problems: string[] = [];
  let documents: unknown[];

  const bytes = text.length * 3 > maxBytes ? new TextEncoder().encode(text).length : text.length;

  if (bytes > maxBytes) {
    return { checks: [], problems: [`The text is too large: at most ${maxBytes} bytes are read`] };
  }

  try {
    // Aliases and nesting are what make a small text expand into a large structure
    documents = yaml
      .loadAll(text, { maxAliases: 50, maxDepth: 32 })
      .filter((document) => document !== null && document !== undefined);
  } catch (error) {
    return { checks: [], problems: [`Not valid YAML: ${firstLine(error)}`] };
  }

  const flattened = documents.flatMap((document) =>
    isRecord(document) && document.kind === "List" && Array.isArray(document.items) ? document.items : [document],
  );

  if (flattened.length === 0) {
    return { checks: [], problems: ["No check in the text"] };
  }

  if (flattened.length > maxChecksPerSource) {
    return {
      checks: [],
      problems: [`A source has at most ${maxChecksPerSource} checks, this one has ${flattened.length}`],
    };
  }

  const checks = flattened.flatMap((document, index) => {
    const check = parseDocument(document, `document ${index + 1}`, problems);

    return check ? [check] : [];
  });
  const seen = new Set<string>();

  for (const check of checks) {
    if (seen.has(check.name)) {
      problems.push(`check ${check.name}: two checks have this name`);
    }
    seen.add(check.name);
  }

  return { checks, problems };
};

/** A check as YAML, the form it is saved and shared in. */
export const formatCustomCheck = (check: CustomCheckSpec): string => {
  const spec: Record<string, unknown> = {
    title: check.title,
    severity: check.severity,
    remedy: check.remedy,
    resources: check.resources.map((ref) => (ref.apiVersion ? { ...ref } : ref.kind)),
  };

  if (check.related.length) spec.related = check.related.map((ref) => (ref.apiVersion ? { ...ref } : ref.kind));
  if (check.match !== undefined) spec.match = check.match;
  if (check.problem !== undefined) spec.problem = check.problem;
  if (check.problems !== undefined) spec.problems = check.problems;
  if (check.message !== undefined) spec.message = check.message;
  if (check.messageExpression !== undefined) spec.messageExpression = check.messageExpression;

  return yaml.dump(
    { apiVersion: customCheckApiVersion, kind: customCheckKind, metadata: { name: check.name }, spec },
    { lineWidth: 120, noRefs: true },
  );
};
