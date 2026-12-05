/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Environment } from "@marcbachmann/cel-js";

import type { KubeObject } from "@freelensapp/kube-object";

const quantitySuffixes: Record<string, number> = {
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  "": 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
  Pi: 2 ** 50,
  Ei: 2 ** 60,
};

/** A Kubernetes quantity ("250m", "1.5Gi", "2") as a number of its unit: cores, bytes. */
export const parseQuantity = (value: string): number => {
  const match = /^([+-]?[0-9.]+(?:[eE][+-]?[0-9]+)?)([a-zA-Z]*)$/.exec(value.trim());
  const factor = match ? quantitySuffixes[match[2]] : undefined;

  if (!match || factor === undefined) {
    throw new Error(`Not a quantity: "${value}"`);
  }

  return Number(match[1]) * factor;
};

/**
 * The CEL of the checks: the standard library with optional fields (`object.?spec.?replicas`),
 * and `quantity()`. Variables need no declaration, so that `object`, `related` and `now` are
 * whatever the evaluation passes.
 */
export const checkCelEnvironment = new Environment({
  unlistedVariablesAreDyn: true,
  enableOptionalTypes: true,
  homogeneousAggregateLiterals: false,
  // An expression of a check is a line or two: the limits stop one made to be large, at parse time.
  limits: { maxAstNodes: 5_000, maxDepth: 64, maxListElements: 100, maxMapEntries: 100 },
}).registerFunction("quantity(string): double", (value: string) => parseQuantity(value), {
  description: "A Kubernetes quantity as a number: quantity('500m') is 0.5, quantity('1Gi') is 1073741824.",
});

/** The first line of an error: what is wrong, without the line of CEL and the caret that follow. */
export const firstLine = (error: unknown) => String(error instanceof Error ? error.message : error).split("\n")[0];

export type CompiledExpression = (context: Record<string, unknown>) => unknown;

/** Parses an expression; throws with what is wrong and where. */
export const compileExpression = (expression: string): CompiledExpression => {
  const evaluate = checkCelEnvironment.parse(expression);

  return (context) => evaluate(context);
};

const plainViews = new WeakMap<KubeObject, Record<string, unknown>>();

/**
 * The object as CEL reads it: its own fields, without the methods of its class. Computed once per
 * object: a store replaces an object that changed, so a view never goes stale.
 */
export const plainView = (object: KubeObject): Record<string, unknown> => {
  let view = plainViews.get(object);

  if (!view) {
    view = { ...(object as unknown as Record<string, unknown>) };
    plainViews.set(object, view);
  }

  return view;
};
