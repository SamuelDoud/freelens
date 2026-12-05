/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { setLoopStep } from "@marcbachmann/cel-js";
import { byNamespace } from "../checks/shared";
import { compileExpression, firstLine, plainView } from "./cel";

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

/** What one run of a check may spend reading related objects: a check that needs more is stopped. */
export interface CheckBudget {
  /** How many objects of the related lists it may read in one run */
  reads: number;
  /** How many iterations of the loops of its CEL (`exists`, `map`, `all`…) it may make in one run */
  steps: number;
  /** How long it may run */
  ms: number;
  /** The clock, for tests */
  now?: () => number;
}

export const defaultCheckBudget: CheckBudget = { reads: 2_000_000, steps: 2_000_000, ms: 500 };

/** How many reads pass between looks at the clock, which costs more than a read. */
const readsPerClockLook = 1024;
const stepsPerClockLook = 1024;
const objectsPerClockLook = 256;

class BudgetExhausted extends Error {}

/**
 * The reads, the loop iterations and the time of one run. Once the budget is spent every read of a
 * related list and every iteration of a loop throws, so that `exists()` and the other macros of CEL,
 * which swallow an error to keep looking, cannot go on.
 */
const createMeter = ({ reads: readLimit, steps: stepLimit, ms, now = () => performance.now() }: CheckBudget) => {
  const started = now();
  let reads = 0;
  let steps = 0;
  let objects = 0;
  let exhausted: string | undefined;

  const exhaust = (reason: string): never => {
    exhausted = reason;
    throw new BudgetExhausted(reason);
  };
  const lookAtClock = () => {
    if (now() - started > ms) {
      exhaust(`stopped: ran longer than ${ms} ms in one run`);
    }
  };

  return {
    exhausted: () => exhausted,
    read: () => {
      if (exhausted) {
        throw new BudgetExhausted(exhausted);
      }

      if (++reads > readLimit) {
        exhaust(`stopped: read more than ${readLimit} related objects in one run`);
      }

      if (reads % readsPerClockLook === 0) {
        lookAtClock();
      }
    },
    /** Before each iteration of a loop of CEL, wherever the list it loops over comes from */
    step: () => {
      if (exhausted) {
        throw new BudgetExhausted(exhausted);
      }

      if (++steps > stepLimit) {
        exhaust(`stopped: ran more than ${stepLimit} loop iterations in one run`);
      }

      if (steps % stepsPerClockLook === 0) {
        lookAtClock();
      }
    },
    /** Before each object, so that a check that reads nothing is bounded in time too */
    beforeObject: () => {
      if (exhausted) {
        return exhausted;
      }

      if (++objects % objectsPerClockLook === 0) {
        try {
          lookAtClock();
        } catch {
          return exhausted;
        }
      }

      return undefined;
    },
  };
};

const isIndex = (property: string | symbol): property is string =>
  typeof property === "string" && property.length > 0 && property.charCodeAt(0) >= 48 && property.charCodeAt(0) <= 57;

/** The list, with every read of an element counted: CEL loops read `length` and then each `items[i]`. */
const metered = <T>(list: T[], read: () => void): T[] =>
  new Proxy(list, {
    get(target, property, receiver) {
      if (isIndex(property)) {
        read();
      }

      return Reflect.get(target, property, receiver);
    },
  });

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
export const customCheckDefinition = (
  spec: CustomCheckSpec,
  source: CheckSource,
  budget: Partial<CheckBudget> = {},
): CheckDefinition => {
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
    run: (inputs, finding, reportError, reportStopped) => {
      const meter = createMeter({ ...defaultCheckBudget, ...budget });

      // The loops of CEL call the hook of the patched library for each iteration; a run is
      // synchronous, so the hook is the meter of this run alone
      setLoopStep(meter.step);

      try {
        return runMetered(inputs, finding, reportError, reportStopped, meter);
      } finally {
        setLoopStep(undefined);
      }
    },
  };

  function runMetered(
    { objectsOf = () => [], now }: Parameters<CheckDefinition["run"]>[0],
    finding: Parameters<CheckDefinition["run"]>[1],
    reportError: NonNullable<Parameters<CheckDefinition["run"]>[2]> = () => {},
    reportStopped: NonNullable<Parameters<CheckDefinition["run"]>[3]> = () => {},
    meter: ReturnType<typeof createMeter>,
  ): Finding[] {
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
            metered(namespace === undefined ? all : (byNamespace.get(namespace) ?? []).map(plainView), meter.read),
          ]),
        );
        relatedByNamespace.set(key, views);
      }

      return views;
    };
    const time = new Date(now);
    const objects = spec.resources.flatMap((ref: ResourceRef) => objectsOf(ref));

    const evaluate = (object: KubeObject): Finding[] => {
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
        // Not a fault of the object: the run is over, and its caller says so
        if (!(error instanceof BudgetExhausted)) {
          reportError(object, firstLine(error));
        }

        return [];
      }
    };
    const found: Finding[] = [];

    for (const object of objects) {
      const stopped = meter.beforeObject();

      if (stopped) {
        reportStopped(stopped);
        break;
      }

      const findings = evaluate(object);
      const spent = meter.exhausted();

      // What an expression answered while its reads threw is not an answer
      if (spent) {
        reportStopped(spent);
        break;
      }

      for (const each of findings) {
        found.push(each);
      }
    }

    return found;
  }
};
