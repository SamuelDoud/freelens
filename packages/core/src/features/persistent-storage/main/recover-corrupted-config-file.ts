/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import fs from "node:fs";
import path from "node:path";

import type { StoredValueType } from "../common/storage";

export interface ConfigFileParams {
  readonly cwd: string;
  readonly configName: string;
  readonly fileExtension?: unknown;
  readonly encryptionKey?: unknown;
  readonly serialize?: unknown;
  readonly deserialize?: unknown;
}

export interface RecoverCorruptedConfigFileParams extends ConfigFileParams {
  readonly storedTypes?: Readonly<Partial<Record<string, StoredValueType>>>;
}

export type ConfigFileRecovery = { readonly filePath: string; readonly reason: string } & (
  | { readonly backupPath: string }
  | { readonly error: unknown }
);

const backupPathFor = (filePath: string) => {
  const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");

  for (let index = 0; ; index++) {
    const suffix = index === 0 ? "" : `-${index}`;
    const backupPath = `${filePath}.broken-${timestamp}${suffix}`;

    if (!fs.existsSync(backupPath)) {
      return backupPath;
    }
  }
};

const hasStoredType = (value: unknown, type: StoredValueType) => {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return typeof value === type;
  }
};

/**
 * Why the contents cannot be the store, if they cannot. `conf` throws on what
 * is not JSON, and accepts the rest, which the first write would overwrite.
 */
const findCorruption = (contents: string, storedTypes: RecoverCorruptedConfigFileParams["storedTypes"] = {}) => {
  let parsed: unknown;

  try {
    // `conf` skips a byte order mark, which a text editor may save the file with.
    parsed = JSON.parse(contents.replace(/^\uFEFF/, ""));
  } catch {
    return "it is not valid JSON";
  }

  if (!hasStoredType(parsed, "object")) {
    return "it does not hold a settings object";
  }

  for (const [key, type] of Object.entries(storedTypes)) {
    const value = (parsed as Record<string, unknown>)[key];

    if (type && value !== undefined && value !== null && !hasStoredType(value, type)) {
      return `"${key}" is not ${type === "array" || type === "object" ? `an ${type}` : `a ${type}`}`;
    }
  }

  return undefined;
};

/** The file of a plain JSON store, which every application store is, or nothing for any other store. */
const getPlainJsonStorePath = ({
  cwd,
  configName,
  fileExtension,
  encryptionKey,
  serialize,
  deserialize,
}: ConfigFileParams) =>
  [fileExtension, encryptionKey, serialize, deserialize].some((option) => option !== undefined)
    ? undefined
    : path.resolve(cwd, `${configName}.json`);

/**
 * Moves the file of a store aside for the given reason. Returns nothing when
 * there is no file, or when the store is not a plain JSON one.
 */
export const moveConfigFileAside = (params: ConfigFileParams, reason: string): ConfigFileRecovery | undefined => {
  const filePath = getPlainJsonStorePath(params);

  if (!filePath || !fs.existsSync(filePath)) {
    return undefined;
  }

  const backupPath = backupPathFor(filePath);

  try {
    fs.renameSync(filePath, backupPath);
  } catch (error) {
    return { filePath, reason, error };
  }

  return { filePath, reason, backupPath };
};

/**
 * Moves a store file that cannot be the store aside, so that `conf` starts the
 * store from its defaults: one that cannot be read, is not valid JSON, holds
 * no object, or holds one of `storedTypes` with another type. `conf`'s own
 * `clearInvalidConfig` overwrites such a file with the defaults, which leaves
 * nothing to restore the store from.
 *
 * Only a plain JSON store in `<cwd>/<configName>.json` is checked. When the
 * file cannot be moved, the error is returned.
 */
export const recoverCorruptedConfigFile = ({
  storedTypes,
  ...params
}: RecoverCorruptedConfigFileParams): ConfigFileRecovery | undefined => {
  const filePath = getPlainJsonStorePath(params);

  if (!filePath || !fs.existsSync(filePath)) {
    return undefined;
  }

  let contents: string;

  try {
    contents = fs.readFileSync(filePath, "utf-8");
  } catch (error) {
    return moveConfigFileAside(params, `it cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }

  const reason = findCorruption(contents, storedTypes);

  return reason ? moveConfigFileAside(params, reason) : undefined;
};
