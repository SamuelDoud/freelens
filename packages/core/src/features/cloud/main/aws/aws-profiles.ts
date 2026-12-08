/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import path from "node:path";

/** A file larger than this is not an AWS config anyone writes by hand; it is not read. */
export const maxAwsFileBytes = 1024 * 1024;

/** The most names the picker lists. */
export const maxAwsProfiles = 1000;

const sectionName = (line: string) => /^\s*\[\s*([^\]]+?)\s*\]\s*(?:[#;].*)?$/.exec(line)?.[1];

/**
 * The profiles of an AWS config file: `[default]` and `[profile name]`. Its other sections, such as
 * `[sso-session name]` and `[services name]`, are not profiles.
 */
export const configProfileNames = (text: string): string[] =>
  text.split(/\r?\n/).flatMap((line) => {
    const name = sectionName(line);

    if (name === "default") return [name];

    const profile = name && /^profile\s+(.+)$/.exec(name)?.[1].trim();

    return profile ? [profile] : [];
  });

/** The profiles of an AWS shared credentials file: every section is one. */
export const credentialsProfileNames = (text: string): string[] =>
  text.split(/\r?\n/).flatMap((line) => {
    const name = sectionName(line);

    return name ? [name] : [];
  });

/** Where the AWS CLI and SDK read their files: the environment's paths, or `~/.aws`. */
export const awsFilePaths = (env: Readonly<Record<string, string | undefined>>, home: string) => ({
  config: env.AWS_CONFIG_FILE || path.join(home, ".aws", "config"),
  credentials: env.AWS_SHARED_CREDENTIALS_FILE || path.join(home, ".aws", "credentials"),
});

/**
 * The names of the user's AWS profiles, for the picker of Cluster Settings → Cloud: only the
 * section headers are read, never a value. A file that is missing or too large gives none.
 */
export const awsProfileNames = async (
  readText: (filePath: string) => Promise<string | undefined>,
  files: { readonly config: string; readonly credentials: string },
): Promise<string[]> => {
  const [config, credentials] = await Promise.all([readText(files.config), readText(files.credentials)]);
  const names = new Set([...configProfileNames(config ?? ""), ...credentialsProfileNames(credentials ?? "")]);

  return [...names].sort((left, right) => left.localeCompare(right)).slice(0, maxAwsProfiles);
};
