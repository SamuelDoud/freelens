/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { byNamespace } from "../checks/shared";
import { compileExpression, plainView } from "./cel";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, Finding } from "../finding";
import type { CheckSource, CustomCheckSpec, ResourceRef } from "./custom-check";

/** The id of a check from a source: unique across the sources, stable across reloads. */
export const customCheckId = (source: CheckSource, name: string): string => {
  switch (source.type) {
    case "builtin":
      return name;
    case "local":
      return `local/${name}`;
    case "cluster":
      return `cluster/${source.namespace}/${source.name}/${name}`;
  }
};

const firstLine = (error: unknown) => String(error instanceof Error ? error.message : error).split("\n")[0];

const describeValue = (value: unknown) =>
  Array.isArray(value)
    ? "a list"
    : value === null
      ? "null"
      : typeof value === "bigint"
        ? "an int"
        : `a ${typeof value}`;

/**
 * A check of the user as the runner runs it. Its expressions see `object` (the object checked),
 * `related` (by kind, the related objects of its namespace, or of the cluster for a cluster-scoped
 * object) and `now` (a timestamp).
 */
export const customCheckDefinition = (spec: CustomCheckSpec, source: CheckSource): CheckDefinition => {
  const match = spec.match === undefined ? undefined : compileExpression(spec.match);
  const problem = spec.problem === undefined ? undefined : compileExpression(spec.problem);
  const problems = spec.problems === undefined ? undefined : compileExpression(spec.problems);
  const messageExpression =
    spec.messageExpression === undefined ? undefined : compileExpression(spec.messageExpression);

  return {
    id: customCheckId(source, spec.name),
    title: spec.title,
    severity: spec.severity,
    remedy: spec.remedy,
    source,
    spec,
    reads: [...spec.resources, ...spec.related],
    run: ({ objectsOf = () => [], now }, finding, reportError = () => {}) => {
      const related = spec.related.map((ref) => {
        const objects = objectsOf(ref);

        return { kind: ref.kind, all: objects.map(plainView), byNamespace: byNamespace(objects) };
      });
      const relatedByNamespace = new Map<string, Record<string, unknown[]>>();
      const relatedFor = (namespace: string | undefined) => {
        const key = namespace ?? "\0cluster";
        let views = relatedByNamespace.get(key);

        if (!views) {
          views = Object.fromEntries(
            related.map(({ kind, all, byNamespace }) => [
              kind,
              namespace === undefined ? all : (byNamespace.get(namespace) ?? []).map(plainView),
            ]),
          );
          relatedByNamespace.set(key, views);
        }

        return views;
      };
      const time = new Date(now);
      const objects = spec.resources.flatMap((ref: ResourceRef) => objectsOf(ref));

      return objects.flatMap((object: KubeObject): Finding[] => {
        const context = { object: plainView(object), related: relatedFor(object.metadata.namespace), now: time };

        try {
          if (match) {
            const matched = match(context);

            if (matched !== true && matched !== false) {
              reportError(object, `match gave ${describeValue(matched)}, not true or false`);

              return [];
            }

            if (!matched) {
              return [];
            }
          }

          if (problem) {
            const result = problem(context);

            if (result === false) {
              return [];
            }

            if (result !== true) {
              reportError(object, `problem gave ${describeValue(result)}, not true or false`);

              return [];
            }

            const message = messageExpression ? messageExpression(context) : (spec.message ?? spec.title);

            if (typeof message !== "string") {
              reportError(object, `messageExpression gave ${describeValue(message)}, not a string`);

              return [finding(object, spec.title)];
            }

            return [finding(object, message)];
          }

          const messages = problems?.(context);

          if (!Array.isArray(messages) || messages.some((message) => typeof message !== "string")) {
            reportError(object, `problems gave ${describeValue(messages)}, not a list of strings`);

            return [];
          }

          return (messages as string[]).map((message) => finding(object, message));
        } catch (error) {
          reportError(object, firstLine(error));

          return [];
        }
      });
    },
  };
};
