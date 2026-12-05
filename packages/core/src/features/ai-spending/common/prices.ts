/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** The tokens of one call or one run. Cache reads and writes are apart: they cost differently. */
export interface AiTokenUsage {
  /** Input tokens that were not read from or written to the cache */
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export const noTokens: AiTokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export const addTokens = (left: AiTokenUsage, right: AiTokenUsage): AiTokenUsage => ({
  input: left.input + right.input,
  output: left.output + right.output,
  cacheRead: left.cacheRead + right.cacheRead,
  cacheWrite: left.cacheWrite + right.cacheWrite,
});

/**
 * The tokens a cap counts: everything but cache reads, which cost a tenth of an input token and
 * would otherwise make a long conversation look many times bigger than it is.
 */
export const countedTokens = (usage: AiTokenUsage) => usage.input + usage.output + usage.cacheWrite;

/** US dollars per million tokens. A missing cache price is the input price. */
export interface AiModelPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

/**
 * The prices Freelens knows, from the providers' pricing pages; the user can add and change
 * prices in Preferences → AI spending. Claude Code reports the cost of each turn itself, so its
 * models are here only for a server that serves them by the same name.
 */
export const builtinModelPrices: Readonly<Record<string, AiModelPrice>> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1 },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1 },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05 },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "gpt-5.6-sol": { input: 5, output: 30, cacheRead: 0.5 },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02 },
  "gpt-5.5": { input: 5, output: 30, cacheRead: 0.5 },
};

/** A model as a price list names it: no provider prefix ("openai/"), no case. */
export const priceKeyOf = (model: string) => model.trim().toLowerCase().replace(/^.*\//, "");

/** The price of a model: the user's own first, then the built-in one; undefined when neither knows it. */
export function priceOf(
  model: string,
  userPrices: Readonly<Record<string, AiModelPrice>> = {},
): AiModelPrice | undefined {
  const key = priceKeyOf(model);

  if (!key) {
    return undefined;
  }

  const lookup = (prices: Readonly<Record<string, AiModelPrice>>) =>
    Object.entries(prices).find(([name]) => priceKeyOf(name) === key)?.[1];

  return lookup(userPrices) ?? lookup(builtinModelPrices);
}

/** The dearest built-in price of the models a source serves, to estimate a model nobody priced. */
export function highestBuiltinPrice(source: string): AiModelPrice | undefined {
  const prefix = source === "claude" ? "claude-" : source === "codex" ? "gpt-" : undefined;
  const prices = Object.entries(builtinModelPrices).filter(([name]) => prefix !== undefined && name.startsWith(prefix));

  return prices.sort(([, left], [, right]) => right.output - left.output)[0]?.[1];
}

/** What a usage costs at a price, in US dollars. */
export const costOf = (usage: AiTokenUsage, price: AiModelPrice) =>
  (usage.input * price.input +
    usage.output * price.output +
    usage.cacheRead * (price.cacheRead ?? price.input) +
    usage.cacheWrite * (price.cacheWrite ?? price.input)) /
  1_000_000;

export const isModelPrice = (value: unknown): value is AiModelPrice => {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const price = value as Record<string, unknown>;
  const isAmount = (amount: unknown) => typeof amount === "number" && Number.isFinite(amount) && amount >= 0;

  return (
    isAmount(price.input) &&
    isAmount(price.output) &&
    (price.cacheRead === undefined || isAmount(price.cacheRead)) &&
    (price.cacheWrite === undefined || isAmount(price.cacheWrite))
  );
};
