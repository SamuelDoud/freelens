/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * Normalizes a dimension value as the catalog defines it, whatever the platform calls it: verbs
 * upper-case, status codes as classes with 429 on its own, webhook types as `mutating` and
 * `validating`. Values of the other dimensions stay as the cluster names them.
 */
export const normalizeDimension = (dimension: string, value: string): string => {
  switch (dimension) {
    case "verb":
      return value.toUpperCase();
    case "codeClass":
      return value === "429" ? "429" : /^[1-5]\d\d$/.test(value) ? `${value[0]}xx` : "other";
    case "webhookType":
      return value === "admit" || value === "mutating" ? "mutating" : value === "validating" ? "validating" : value;
    case "queue":
    case "result":
      return value.toLowerCase();
    default:
      return value;
  }
};
