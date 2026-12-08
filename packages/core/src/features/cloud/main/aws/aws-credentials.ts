/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { AwsCredentialsTimeoutError } from "./aws-errors";

import type { AwsTarget } from "../../common/target";

type CredentialProviders = typeof import("@aws-sdk/credential-providers");

/** The SDK's credential providers, loaded on first use: nothing of the AWS SDK loads until a cloud call needs it. */
export const loadCredentialProviders = (): Promise<CredentialProviders> => import("@aws-sdk/credential-providers");

/** How long the credentials may take: a `credential_process` that prompts or hangs fails here. */
export const awsCredentialsTimeoutMs = 30_000;

export interface AwsCredentialsDependencies {
  /** The HTTP layer for the SDK's own credential calls (STS, SSO), which logs and allows them like any other. */
  readonly requestHandler: unknown;
  /** Settles once the login shell's environment is merged into the process, which `credential_process` runs with. */
  readonly shellReady: () => Promise<void>;
  readonly timeoutMs?: number;
  readonly loadProviders?: () => Promise<CredentialProviders>;
}

/** AWS credentials as the SDK hands them out: held only by the client that asked, until `expiration`. */
export interface AwsCredentialIdentity {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: Date;
}

export type AwsCredentials = (options?: Record<string, unknown>) => Promise<AwsCredentialIdentity>;

const withTimeout = <Value>(promise: Promise<Value>, timeoutMs: number): Promise<Value> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new AwsCredentialsTimeoutError(timeoutMs)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/**
 * The credentials of the cluster's profile, resolved by the AWS SDK's own providers: `fromIni`
 * runs the profile's `credential_process`, SSO, role or static keys, as the AWS CLI does for the
 * kubeconfig's `aws eks get-token`. Freelens reads no AWS file itself and keeps no credential: the
 * SDK client that asks holds them until their `Expiration`, then asks again.
 *
 * Without a profile in the kubeconfig, the environment's keys and then the default profile are
 * used, as the plugin would. The instance metadata service never is: a workstation's credentials
 * are the user's, not a machine's.
 */
export const awsCredentialsOf = (target: AwsTarget, dependencies: AwsCredentialsDependencies): AwsCredentials => {
  const timeoutMs = dependencies.timeoutMs ?? awsCredentialsTimeoutMs;
  let provider: Promise<AwsCredentials> | undefined;

  const build = async (): Promise<AwsCredentials> => {
    const { createCredentialChain, fromEnv, fromIni, fromTemporaryCredentials } = await (
      dependencies.loadProviders ?? loadCredentialProviders
    )();
    const clientConfig = { region: target.region, requestHandler: dependencies.requestHandler as never };
    const fromProfile = fromIni({
      ...(target.profile ? { profile: target.profile } : {}),
      ...(target.configFile ? { configFilepath: target.configFile } : {}),
      ...(target.credentialsFile ? { filepath: target.credentialsFile } : {}),
      // The files are read again each time, so that a profile fixed while Freelens runs is taken.
      ignoreCache: true,
      clientConfig,
    });
    const base = target.profile ? fromProfile : createCredentialChain(fromEnv(), fromProfile);

    if (!target.roleArn) {
      return base as AwsCredentials;
    }

    return fromTemporaryCredentials({
      masterCredentials: base,
      params: { RoleArn: target.roleArn, RoleSessionName: "freelens" },
      clientConfig,
    }) as AwsCredentials;
  };

  return async (options) => {
    await dependencies.shellReady();

    provider ??= build();

    return withTimeout((await provider)(options), timeoutMs);
  };
};
