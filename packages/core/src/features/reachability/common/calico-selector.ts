/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { Labels } from "./model";

// Calico's selector expressions: `app == 'web' && tier in {'a', 'b'}`, `has(env)`, `!has(canary)`,
// `all()`, `global()`, `k starts with 'x'`, and parentheses. A label that is absent satisfies `!=`
// and `not in`, as in Calico.

export type CalicoSelector = (labels: Labels, global?: boolean) => boolean;

type Token = { type: "word"; value: string } | { type: "string"; value: string } | { type: "op"; value: string };

const tokenize = (text: string): Token[] => {
  const tokens: Token[] = [];
  let index = 0;

  while (index < text.length) {
    const char = text[index];

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    const two = text.slice(index, index + 2);

    if (["==", "!=", "&&", "||"].includes(two)) {
      tokens.push({ type: "op", value: two });
      index += 2;
      continue;
    }

    if ("(){},!".includes(char)) {
      tokens.push({ type: "op", value: char });
      index += 1;
      continue;
    }

    if (char === "'" || char === '"') {
      const end = text.indexOf(char, index + 1);

      if (end < 0) throw new Error("An unterminated string");
      tokens.push({ type: "string", value: text.slice(index + 1, end) });
      index = end + 1;
      continue;
    }

    const word = /^[A-Za-z0-9_.\-/]+/.exec(text.slice(index));

    if (!word) throw new Error(`An unexpected "${char}"`);
    tokens.push({ type: "word", value: word[0] });
    index += word[0].length;
  }

  return tokens;
};

/** Parses a Calico selector; throws on one it cannot read. An empty selector matches everything. */
export const parseCalicoSelector = (text: string | undefined): CalicoSelector => {
  if (!text?.trim()) return () => true;

  const tokens = tokenize(text);
  let position = 0;
  const peek = () => tokens[position];
  const isOp = (value: string) => peek()?.type === "op" && peek()?.value === value;
  const isWord = (value: string) => peek()?.type === "word" && peek()?.value === value;
  const expectOp = (value: string) => {
    if (!isOp(value)) throw new Error(`Expected "${value}"`);
    position += 1;
  };
  const string = () => {
    const token = peek();

    if (token?.type !== "string") throw new Error("Expected a quoted value");
    position += 1;

    return token.value;
  };
  const values = () => {
    expectOp("{");

    const set = new Set<string>();

    while (!isOp("}")) {
      set.add(string());
      if (isOp(",")) position += 1;
      else if (!isOp("}")) throw new Error('Expected "," or "}"');
    }

    position += 1;

    return set;
  };

  const primary = (): CalicoSelector => {
    if (isOp("(")) {
      position += 1;

      const inner = or();

      expectOp(")");

      return inner;
    }

    if (isOp("!")) {
      position += 1;

      const inner = primary();

      return (labels, global) => !inner(labels, global);
    }

    const token = peek();

    if (token?.type !== "word") throw new Error("Expected a label");
    position += 1;

    if (token.value === "all" && isOp("(")) {
      expectOp("(");
      expectOp(")");

      return () => true;
    }

    if (token.value === "global" && isOp("(")) {
      expectOp("(");
      expectOp(")");

      return (_labels, global) => global === true;
    }

    if (token.value === "has" && isOp("(")) {
      expectOp("(");

      const key = peek();

      if (key?.type !== "word") throw new Error("Expected a label in has()");
      position += 1;
      expectOp(")");

      return (labels) => labels[key.value] !== undefined;
    }

    const key = token.value;

    if (isOp("==")) {
      position += 1;

      const value = string();

      return (labels) => labels[key] === value;
    }

    if (isOp("!=")) {
      position += 1;

      const value = string();

      return (labels) => labels[key] !== value;
    }

    if (isWord("in")) {
      position += 1;

      const set = values();

      return (labels) => labels[key] !== undefined && set.has(labels[key]);
    }

    if (isWord("not") && tokens[position + 1]?.value === "in") {
      position += 2;

      const set = values();

      return (labels) => labels[key] === undefined || !set.has(labels[key]);
    }

    for (const [first, test] of [
      ["starts", (value: string, part: string) => value.startsWith(part)],
      ["ends", (value: string, part: string) => value.endsWith(part)],
    ] as const) {
      if (isWord(first) && tokens[position + 1]?.value === "with") {
        position += 2;

        const part = string();

        return (labels) => labels[key] !== undefined && test(labels[key], part);
      }
    }

    if (isWord("contains")) {
      position += 1;

      const part = string();

      return (labels) => labels[key] !== undefined && labels[key].includes(part);
    }

    throw new Error(`Expected an operator after ${key}`);
  };

  const and = (): CalicoSelector => {
    const parts = [primary()];

    while (isOp("&&")) {
      position += 1;
      parts.push(primary());
    }

    return parts.length === 1 ? parts[0] : (labels, global) => parts.every((part) => part(labels, global));
  };

  const or = (): CalicoSelector => {
    const parts = [and()];

    while (isOp("||")) {
      position += 1;
      parts.push(and());
    }

    return parts.length === 1 ? parts[0] : (labels, global) => parts.some((part) => part(labels, global));
  };

  const selector = or();

  if (position < tokens.length) throw new Error(`Unexpected "${tokens[position].value}"`);

  return selector;
};
