/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { commandName, optionValue } from "../../../common/detection";

import type { ExecPluginSignal } from "../../../common/provider";

/** The command of a kubeconfig's credential plugin that gets an EKS token, found inside any wrapper around it. */
export interface EksTokenCommand {
  readonly tool: "aws" | "aws-iam-authenticator";
  /** The wrappers it runs in, outermost first: "aws-vault", "env", "sh -c". */
  readonly wrappers: readonly string[];
  readonly clusterName?: string;
  readonly region?: string;
  readonly profile?: string;
  readonly roleArn?: string;
  /** The environment the token command runs with: the kubeconfig's, and what the wrappers set. */
  readonly env: Readonly<Record<string, string>>;
  /** For the user: "aws eks get-token" or "aws eks get-token via aws-vault". */
  readonly description: string;
}

interface CommandLine {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly wrappers: readonly string[];
  /** What a wrapper says of the credentials the command gets: aws-vault's or granted's profile and region. */
  readonly wrapperProfile?: string;
  readonly wrapperRegion?: string;
}

/** Wrappers inside wrappers deeper than this are not followed. */
const maxDepth = 4;

const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/**
 * The words of a shell command line, or undefined when it does more than run one command: a
 * pipe, a list, a redirection, a substitution or a variable, whose result only the shell knows.
 */
export const shellWords = (line: string): string[] | undefined => {
  const words: string[] = [];
  let word: string | undefined;
  let quote: "'" | '"' | undefined;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];

    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      continue;
    }

    if (char === "$" || char === "`") return undefined;

    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === "\\" && index + 1 < line.length && '"\\'.includes(line[index + 1])) word += line[++index];
      else word += char;
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (char === "\\" && index + 1 < line.length) {
      word = (word ?? "") + line[++index];
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (";&|<>()#".includes(char)) {
      return undefined;
    } else {
      word = (word ?? "") + char;
    }
  }

  if (quote) return undefined;
  if (word !== undefined) words.push(word);

  return words;
};

/** A command line from shell words: leading `NAME=value` assignments and `exec` become its environment. */
const fromWords = (words: readonly string[], outer: CommandLine, wrapper: string): CommandLine | undefined => {
  const env: Record<string, string> = { ...outer.env };
  let index = 0;

  for (; index < words.length; index += 1) {
    const match = assignment.exec(words[index]);

    if (!match) break;
    env[match[1]] = match[2];
  }

  if (words[index] === "exec") index += 1;
  if (index >= words.length) return undefined;

  return { ...outer, command: words[index], args: words.slice(index + 1), env, wrappers: [...outer.wrappers, wrapper] };
};

/** `env [-i] [-u NAME] [NAME=value]… command args…` */
const unwrapEnv = (line: CommandLine): CommandLine | undefined => {
  const env: Record<string, string> = { ...line.env };
  let index = 0;

  for (; index < line.args.length; index += 1) {
    const arg = line.args[index];
    const match = assignment.exec(arg);

    if (arg === "--") {
      index += 1;
      break;
    }

    if (arg === "-u" || arg === "--unset") {
      delete env[line.args[++index] ?? ""];
    } else if (arg.startsWith("--unset=")) {
      delete env[arg.slice("--unset=".length)];
    } else if (arg === "-i" || arg === "--ignore-environment") {
      for (const key of Object.keys(env)) delete env[key];
    } else if (match) {
      env[match[1]] = match[2];
    } else if (arg.startsWith("-")) {
      // `-S` splits a string, `-C` changes the directory: more than this reads.
      return undefined;
    } else {
      break;
    }
  }

  return index < line.args.length
    ? {
        ...line,
        command: line.args[index],
        args: line.args.slice(index + 1),
        env,
        wrappers: [...line.wrappers, "env"],
      }
    : undefined;
};

/** `sh -c "command args…"`, and the same of bash, zsh and dash, `-lc` and the like included. */
const unwrapShell = (line: CommandLine, shell: string): CommandLine | undefined => {
  const flag = line.args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));

  if (flag < 0 || line.args.slice(0, flag).some((arg) => !arg.startsWith("-"))) return undefined;

  const words = shellWords(line.args[flag + 1] ?? "");

  return words ? fromWords(words, line, `${shell} -c`) : undefined;
};

/** The flags of aws-vault, and of its `exec`, that take a value. */
const awsVaultValueFlags = new Set([
  "--backend",
  "--prompt",
  "--keychain",
  "--secret-service-collection",
  "--pass-dir",
  "--pass-cmd",
  "--pass-prefix",
  "--file-dir",
  "--duration",
  "-d",
  "--mfa-token",
  "-t",
  "--region",
]);

/** `aws-vault [flags] exec [flags] <profile> [--] command args…` */
const unwrapAwsVault = (line: CommandLine): CommandLine | undefined => {
  const { args } = line;
  let index = 0;

  for (; index < args.length && args[index] !== "exec"; index += 1) {
    if (!args[index].startsWith("-")) return undefined;
    if (awsVaultValueFlags.has(args[index])) index += 1;
  }

  let profile: string | undefined;
  let region: string | undefined;

  for (index += 1; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--") {
      index += 1;
      break;
    }

    if (arg.startsWith("-")) {
      if (arg === "--region") region = args[index + 1];
      if (arg.startsWith("--region=")) region = arg.slice("--region=".length);
      if (awsVaultValueFlags.has(arg)) index += 1;
      continue;
    }

    if (profile !== undefined) break;
    profile = arg;
  }

  if (!profile || index >= args.length) return undefined;

  return {
    ...line,
    command: args[index],
    args: args.slice(index + 1),
    wrappers: [...line.wrappers, "aws-vault"],
    wrapperProfile: profile,
    ...(region ? { wrapperRegion: region } : {}),
  };
};

/** The flags of granted's `assume` that take a value. */
const assumeValueFlags = new Set([
  "--exec",
  "-x",
  "--region",
  "-r",
  "--duration",
  "-d",
  "--mfa-token",
  "--chain",
  "-c",
  "--service",
  "-s",
  "--console-destination",
  "--browser-profile",
  "-bp",
  "--sso-region",
  "--sso-start-url",
]);

/** `assume <profile> --exec "command args…"`: granted's, which takes the command as one string. */
const unwrapAssume = (line: CommandLine, name: string): CommandLine | undefined => {
  const { args } = line;
  const command = optionValue(args, "--exec", "-x");
  const region = optionValue(args, "--region", "-r");
  let profile: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg.startsWith("-")) {
      if (assumeValueFlags.has(arg)) index += 1;
      continue;
    }

    profile = arg;
    break;
  }

  const words = command ? shellWords(command) : undefined;
  const inner = words && fromWords(words, line, name);

  return inner && profile ? { ...inner, wrapperProfile: profile, ...(region ? { wrapperRegion: region } : {}) } : inner;
};

const isAwsGetToken = (args: readonly string[]) => args.includes("eks") && args.includes("get-token");

const tokenCommandOf = (line: CommandLine, tool: EksTokenCommand["tool"]): EksTokenCommand => {
  const { args, env, wrappers } = line;
  const envRegion = env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  const clusterName =
    tool === "aws" ? optionValue(args, "--cluster-name", "--cluster-id") : optionValue(args, "-i", "--cluster-id");
  const region = optionValue(args, "--region") ?? envRegion ?? line.wrapperRegion;
  const profile =
    (tool === "aws" ? optionValue(args, "--profile") : undefined) ?? env.AWS_PROFILE ?? line.wrapperProfile;
  const roleArn = tool === "aws" ? optionValue(args, "--role-arn") : optionValue(args, "-r", "--role");
  const name = tool === "aws" ? "aws eks get-token" : "aws-iam-authenticator";

  return {
    tool,
    wrappers,
    env,
    ...(clusterName ? { clusterName } : {}),
    ...(region ? { region } : {}),
    ...(profile ? { profile } : {}),
    ...(roleArn ? { roleArn } : {}),
    description: wrappers.length > 0 ? `${name} via ${wrappers.join(", ")}` : name,
  };
};

const find = (line: CommandLine, depth: number): EksTokenCommand | undefined => {
  const name = commandName({ command: line.command, args: [], env: {} });

  if (name === "aws") return isAwsGetToken(line.args) ? tokenCommandOf(line, "aws") : undefined;
  if (name === "aws-iam-authenticator") {
    return line.args.includes("token") ? tokenCommandOf(line, "aws-iam-authenticator") : undefined;
  }
  if (depth >= maxDepth) return undefined;

  const inner =
    name === "env"
      ? unwrapEnv(line)
      : ["sh", "bash", "zsh", "dash"].includes(name)
        ? unwrapShell(line, name)
        : name === "aws-vault"
          ? unwrapAwsVault(line)
          : name === "assume" || name === "assumego"
            ? unwrapAssume(line, name)
            : undefined;

  return inner && find(inner, depth + 1);
};

/**
 * The `aws eks get-token` or `aws-iam-authenticator token` a kubeconfig's credential plugin runs,
 * as it is or inside the wrappers corporate setups put around it: `aws-vault exec`, granted's
 * `assume --exec`, `env NAME=value`, `sh -c`. Undefined unless the command line really is one of
 * them: a wrapper not understood ties no credentials.
 */
export const eksTokenCommand = (exec: ExecPluginSignal | undefined): EksTokenCommand | undefined =>
  exec ? find({ command: exec.command, args: exec.args, env: exec.env, wrappers: [] }, 0) : undefined;
