/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { JSONPath } from "@astronautlabs/jsonpath";
import { namedCaptures } from "./named-captures";
import { isDefined } from "./type-narrowing";

const slashDashSearch = /[/\\-]/g;
const pathByBareDots = /(?<=\w)\./;
const textBeforeFirstSquare = /^.*(?=\[)/g;
const backSlash = /\\/g;
const kubectlOptionPrefix = /^\$?\.?(?<pathExpression>.*)/;
const sliceVersion = /\[]/g;
const tripleDotName = /\.\.\.(?<trailing>.)/g;
const trailingDotDot = /\.\.$/;

/**
 * The GO package that kubectl and kubernetes uses for its JSONpath implementation has some
 * shorthand conveniences that are not part of the official spec. This function tries to convert
 * those shorthands to the official spec.
 *
 * Known shorthands:
 * - Leading `$` is optional (but implied)
 * - The string `/` can be used without a leading `\` escapement
 * - The string `\.` is used to denote the "value of '.'" and not "next key"
 * - The string `-` can be used while not in quotes
 * - `[]` as shorthand for `[0]`
 * - Remove `..` at the end of a path, we will just format it slightly differently
 * - Allow `...foo` as well as `..foo`
 */
export function convertKubectlJsonPathToNodeJsonPath(jsonPath: string) {
  // Every part of the pattern is optional, so it matches anything and
  // `pathExpression` always participates
  const captures = namedCaptures<{ pathExpression: string }>(kubectlOptionPrefix, jsonPath);
  let start = "$";

  if (!captures) {
    return start;
  }

  let { pathExpression } = captures;

  if (pathExpression.match(slashDashSearch)) {
    const [first, ...rest] = pathExpression.split(pathByBareDots);

    pathExpression = `${convertToIndexNotation(first, true)}${rest.map((value) => convertToIndexNotation(value)).join("")}`;
  }

  pathExpression = pathExpression.replace(trailingDotDot, "");
  pathExpression = pathExpression.replace(tripleDotName, "..$<trailing>");

  if (!pathExpression.startsWith("[")) {
    start += ".";
  }

  // strip '\' characters from the result
  return `${start}${pathExpression.replace(backSlash, "").replace(sliceVersion, "[0]")}`;
}

function convertToIndexNotation(key: string, firstItem = false) {
  if (key.match(slashDashSearch)) {
    if (key.includes("[")) {
      // handle cases where key contains [...]
      const keyToConvert = key.match(textBeforeFirstSquare); // get the text from the key before '['

      if (keyToConvert && keyToConvert[0].match(slashDashSearch)) {
        // check if that part contains illegal characters
        return key.replace(keyToConvert[0], `['${keyToConvert[0]}']`); // surround key with '[' and ']'
      } else {
        return `.${key}`; // otherwise return as is with leading '.'
      }
    }

    return `['${key}']`;
  } else {
    // no illegal characters found, do not touch
    const prefix = firstItem ? "" : ".";

    return `${prefix}${key}`;
  }
}

export function formatJSONValue(value: unknown): string {
  if (value == null) {
    return "";
  }

  if (Array.isArray(value)) {
    return value.map(formatJSONValue).join(", ");
  }

  if (typeof value === "object") {
    return JSON.stringify(value);
  }

  return String(value);
}

type JsonPathReader = (value: any) => unknown;

const equalityFilter = /^\?\(@\.(?<key>[a-zA-Z_]\w*)\s*==\s*(?<quote>["'])(?<text>[^"'\\]*)\k<quote>\)$/;

/**
 * Reads a component that has at most one value, with the same result as the library.
 * `undefined` for any other component, which only the library evaluates.
 */
function getComponentReader({ operation, scope, expression }: any): JsonPathReader | undefined {
  switch (`${scope} ${operation} ${expression.type}`) {
    case "child member identifier":
    case "child subscript string_literal":
      return (value) => (value instanceof Object ? value[expression.value] : undefined);
    case "child subscript numeric_literal":
      return (value) => (Array.isArray(value) ? value[expression.value] : undefined);
    case "child subscript filter_expression": {
      const filter = namedCaptures<{ key: string; text: string }>(equalityFilter, expression.value);

      if (!filter) {
        return undefined;
      }

      // `==`, as the library evaluates the filter as JavaScript
      const isMatch = (item: any) => item?.[filter.key] == filter.text;

      return (value) => {
        // MobX tracks an empty observable array by its own `find()`, not by `Object.values()`
        if (Array.isArray(value)) {
          return value.find(isMatch);
        }

        return value instanceof Object ? Object.values(value).find(isMatch) : undefined;
      };
    }
    default:
      return undefined;
  }
}

function createJsonPathReader(path: string): JsonPathReader {
  const query = JSONPath.stringify(JSONPath.parse(convertKubectlJsonPathToNodeJsonPath(path)));
  const [, ...components]: any[] = JSONPath.parse(query);
  const readers = components.map(getComponentReader);

  if (readers.every(isDefined)) {
    return (obj) => readers.reduce((value, read) => read(value), obj);
  }

  const isSlice = components.some(({ expression }) => expression.type === "slice" || expression.type === "wildcard");

  return (obj) => {
    const value = JSONPath.query(obj, query, isSlice ? Infinity : 1);

    return isSlice ? value : value[0];
  };
}

const maxJsonPathReaders = 1000;
const jsonPathReaders = new Map<string, JsonPathReader>();

/**
 * Parsing a path costs far more than reading it, and a list reads the same few
 * paths from each of its objects on every render: a path is parsed once.
 */
function getJsonPathReader(path: string): JsonPathReader {
  let reader = jsonPathReaders.get(path);

  if (!reader) {
    reader = createJsonPathReader(path);

    if (jsonPathReaders.size >= maxJsonPathReaders) {
      jsonPathReaders.clear();
    }

    jsonPathReaders.set(path, reader);
  }

  return reader;
}

/**
 * This function is a safer version of `JSONPath.value(obj, path)` with untrusted jsonpath strings
 */
export function safeJSONPathValue(obj: object, path: string): unknown {
  try {
    return getJsonPathReader(path)(obj);
  } catch (error) {
    // something failed
    console.warn("[JSON-PATH]: failed to parse jsonpath", error);

    return undefined;
  }
}
