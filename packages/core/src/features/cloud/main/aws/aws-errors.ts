/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { trimStderr } from "../../common/redact";
import { CloudUnavailableError } from "../../common/unavailable";

import type { AwsTarget } from "../../common/target";
import type { CloudUnavailable } from "../../common/unavailable";

/** The credentials took longer than their bound, as a hung `credential_process` would. */
export class AwsCredentialsTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`The credentials were not resolved within ${Math.round(timeoutMs / 1000)} s`);
    this.name = "AwsCredentialsTimeoutError";
  }
}

const profileName = (target: AwsTarget) => target.profile ?? "default";

const deniedCodes =
  /^(AccessDenied|AccessDeniedException|UnauthorizedOperation|UnauthorizedException|AuthorizationError)$/;
const expiredCodes =
  /^(ExpiredToken|ExpiredTokenException|RequestExpired|InvalidClientTokenId|UnrecognizedClientException|InvalidToken)$/;
const networkCodes = /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/;

const credentialProcessOf: Record<NonNullable<AwsTarget["credentialWrapper"]>, (profile: string) => string> = {
  "aws-vault": (profile) => `aws-vault export --format=json ${profile}`,
  granted: (profile) => `granted credential-process --profile ${profile}`,
};

/**
 * The kubeconfig's plugin runs inside aws-vault or granted, which may keep the profile's keys in a
 * keychain the SDK cannot read; the profile can hand them over through a `credential_process`.
 */
const wrapperHint = (target: AwsTarget) =>
  target.credentialWrapper
    ? ` The kubeconfig runs aws through ${target.credentialWrapper}, whose keychain the AWS SDK cannot read: give the profile \`credential_process = ${credentialProcessOf[target.credentialWrapper](profileName(target))}\`, or pick another profile in Cluster Settings → Cloud.`
    : "";

/** What `exec` puts in its error after the command line: the command's stderr. */
const stderrOfProcessError = (message: string) => {
  const newline = message.indexOf("\n");

  return newline >= 0 ? message.slice(newline + 1) : "";
};

/**
 * Why an AWS call failed, in the terms the views show. An SSO session that ended is matched by
 * the error's name and `aws sso login`, never by its whole message, which differs between SDK
 * versions.
 */
export const classifyAwsError = (error: unknown, target: AwsTarget, permission?: string): CloudUnavailable => {
  if (error instanceof CloudUnavailableError) {
    return error.unavailable;
  }

  const name = (error as { name?: string })?.name ?? "";
  const code = (error as { code?: string; Code?: string })?.code ?? (error as { Code?: string })?.Code ?? name;
  const message = error instanceof Error ? error.message : String(error);
  const profile = profileName(target);

  if (error instanceof AwsCredentialsTimeoutError) {
    return {
      reason: "credentials-expired",
      message: `The credentials of the AWS profile ${profile} took longer than ${Math.round(error.timeoutMs / 1000)} s: its credential_process or SSO did not answer.`,
    };
  }

  if ((name === "CredentialsProviderError" || name === "TokenProviderError") && /aws sso login/i.test(message)) {
    return {
      reason: "credentials-expired",
      message: `The SSO session of the AWS profile ${profile} has expired.`,
      fix: { kind: "command", text: `aws sso login --profile ${profile}` },
    };
  }

  if (name === "CredentialsProviderError" && /credential_process|Command failed/i.test(message)) {
    const stderr = trimStderr(stderrOfProcessError(message));

    return {
      reason: "credentials-expired",
      message: `The credential_process of the AWS profile ${profile} failed.`,
      ...(stderr ? { stderr } : {}),
    };
  }

  if (name === "CredentialsProviderError" || name === "TokenProviderError") {
    return {
      reason: "no-credentials",
      message: `No credentials for the AWS profile ${profile}: ${trimStderr(message, { maxLines: 2, maxChars: 300 })}${wrapperHint(target)}`,
    };
  }

  if (expiredCodes.test(code)) {
    return {
      reason: "credentials-expired",
      message: `AWS refused the credentials of the profile ${profile} as expired or unknown (${code}).`,
      ...(target.profile ? { fix: { kind: "command" as const, text: `aws sso login --profile ${profile}` } } : {}),
    };
  }

  if (
    deniedCodes.test(code) ||
    (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 403
  ) {
    return {
      reason: "cloud-denied",
      message: `AWS denied ${permission ?? "the call"} to the profile ${profile}${permission ? `: grant ${permission}` : ""}.`,
    };
  }

  const cause = (error as { cause?: { code?: string } })?.cause?.code;

  if (
    networkCodes.test(code) ||
    (cause && networkCodes.test(cause)) ||
    name === "TimeoutError" ||
    name === "AbortError" ||
    /fetch failed/i.test(message)
  ) {
    return {
      reason: "unreachable",
      message: `AWS could not be reached: ${trimStderr(message, { maxLines: 1, maxChars: 200 })}`,
    };
  }

  return {
    reason: "unreachable",
    message: `The AWS call failed: ${code}: ${trimStderr(message, { maxLines: 2, maxChars: 300 })}`,
  };
};
