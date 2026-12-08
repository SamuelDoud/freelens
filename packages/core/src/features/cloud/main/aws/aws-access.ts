/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { findAwsQueryOperation, findHttpOperation } from "../../common/operations";
import { CloudUnavailableError } from "../../common/unavailable";
import { textOf } from "../cloud-fetch";
import { awsCredentialsOf } from "./aws-credentials";
import { bodyOf, CloudFetchHttpHandler, urlOf } from "./request-handler";

import type { CloudPurpose } from "../../common/clouds";
import type { CloudOperation } from "../../common/operations";
import type { AwsTarget } from "../../common/target";
import type { CloudFetch } from "../cloud-fetch";
import type { CloudCallContext, CloudCallUnits, CloudGate } from "../cloud-gate";
import type { AwsCredentialIdentity, AwsCredentials, AwsCredentialsDependencies } from "./aws-credentials";
import type { AwsHttpHandler, AwsHttpRequest } from "./request-handler";

type EksModule = typeof import("@aws-sdk/client-eks");

/** The EKS client, loaded on first use: nothing of the AWS SDK loads until a cloud call needs it. */
export const loadEks = (): Promise<EksModule> => import("@aws-sdk/client-eks");

/** What an AWS SDK client is configured with, for a cluster and a purpose. */
export interface AwsClientConfig {
  readonly region: string;
  readonly credentials: AwsCredentials;
  readonly requestHandler: AwsHttpHandler;
  readonly maxAttempts: number;
}

/** A client of the AWS SDK, as far as Freelens needs to know it. */
export interface AwsSdkClient {
  readonly middlewareStack: {
    add: (middleware: never, options: { step: "initialize"; name: string; priority?: "high" }) => void;
  };
  destroy?: () => void;
}

export interface AwsAccessDependencies {
  readonly gate: CloudGate;
  readonly fetch: CloudFetch;
  readonly shellReady: AwsCredentialsDependencies["shellReady"];
  readonly credentialsTimeoutMs?: number;
  readonly loadProviders?: AwsCredentialsDependencies["loadProviders"];
  readonly loadEks?: () => Promise<EksModule>;
  readonly now?: () => number;
}

/** The units of the billed AWS operations, from a command's input. */
const awsUnits = (operation: CloudOperation, input: unknown): CloudCallUnits<unknown> => {
  if (operation.id === "cloudwatch:GetMetricData") {
    const queries = (input as { MetricDataQueries?: unknown[] } | undefined)?.MetricDataQueries;

    return { estimate: Array.isArray(queries) ? queries.length : 1 };
  }

  return {};
};

const stsAction = (request: AwsHttpRequest) => {
  const body = bodyOf(request);
  const text = typeof body === "string" ? body : body ? new TextDecoder().decode(body) : "";

  return new URLSearchParams(text).get("Action") ?? "";
};

/**
 * The HTTP layer of the SDK's own credential calls: STS for a role, SSO for a profile's credentials
 * and token. They are logged and allowed like every other call, for the purpose `credentials`.
 */
class GatedCredentialsHandler implements AwsHttpHandler {
  readonly metadata = { handlerProtocol: "h1" };

  constructor(
    private readonly inner: CloudFetchHttpHandler,
    private readonly gate: CloudGate,
    private readonly context: CloudCallContext,
  ) {}

  handle(request: AwsHttpRequest, options?: { abortSignal?: unknown }) {
    const operation = /^sts\./.test(request.hostname)
      ? findAwsQueryOperation("sts", stsAction(request))
      : findHttpOperation(request.method, urlOf({ ...request, query: undefined }));

    return this.gate.call(this.context, operation, `${request.method} ${request.hostname}${request.path}`, () =>
      this.inner.handle(request, options),
    );
  }

  updateHttpClientConfig() {}

  httpHandlerConfigs() {
    return {};
  }

  destroy() {}
}

/** Credentials kept until five minutes before they expire, as the SDK's clients keep them; for the signer of the Query calls. */
const memoized = (credentials: AwsCredentials, now: () => number): AwsCredentials => {
  let held: AwsCredentialIdentity | undefined;

  return async (options) => {
    if (held && (!held.expiration || held.expiration.getTime() - now() > 5 * 60 * 1000)) {
      return held;
    }

    held = await credentials(options);

    return held;
  };
};

const ec2Host = (region: string) =>
  region.startsWith("cn-") ? `ec2.${region}.amazonaws.com.cn` : `ec2.${region}.amazonaws.com`;

/** The EC2 Query API answers in XML; its parser is loaded with the call, as the SDK is. */
const parseXml = async (text: string) => {
  const { XMLParser } = await import("fast-xml-parser");

  return new XMLParser({ ignoreAttributes: true, parseTagValue: false, isArray: (name) => name === "item" }).parse(
    text,
  ) as Record<string, any>;
};

/** An error of an AWS Query API, with its code as the SDK's errors have it. */
export class AwsQueryError extends Error {
  readonly $metadata: { httpStatusCode: number };

  constructor(
    readonly code: string,
    message: string,
    status: number,
  ) {
    super(message);
    this.name = code;
    this.$metadata = { httpStatusCode: status };
  }
}

/**
 * Everything AWS of one cluster: its credentials, and its clients for each purpose, all through the
 * gate. Dropped when the cluster disconnects, with whatever credentials the clients hold.
 */
export class AwsClusterAccess {
  private readonly http: CloudFetchHttpHandler;
  readonly credentials: AwsCredentials;
  private readonly clients = new Map<string, AwsSdkClient>();
  private signerCredentials: AwsCredentials | undefined;

  constructor(
    readonly cluster: { readonly id: string; readonly name: string },
    readonly target: AwsTarget,
    private readonly dependencies: AwsAccessDependencies,
  ) {
    this.http = new CloudFetchHttpHandler(dependencies.fetch);
    this.credentials = awsCredentialsOf(target, {
      requestHandler: new GatedCredentialsHandler(this.http, dependencies.gate, this.context("credentials")),
      shellReady: dependencies.shellReady,
      timeoutMs: dependencies.credentialsTimeoutMs,
      loadProviders: dependencies.loadProviders,
    });
  }

  context(purpose: CloudPurpose): CloudCallContext {
    return { cloud: "aws", purpose, cluster: this.cluster };
  }

  config(): AwsClientConfig {
    return {
      region: this.target.region,
      credentials: this.credentials,
      requestHandler: this.http,
      maxAttempts: 3,
    };
  }

  /**
   * A client of any AWS SDK package, for a purpose: every command it sends goes through the gate.
   * `key` names the client among those of the cluster, such as "cloudwatch".
   */
  client<Client extends AwsSdkClient>(
    purpose: CloudPurpose,
    key: string,
    create: (config: AwsClientConfig) => Client,
  ): Client {
    const id = `${key}\0${purpose}`;
    const known = this.clients.get(id);

    if (known) {
      return known as Client;
    }

    const client = create(this.config());

    client.middlewareStack.add(this.dependencies.gate.awsMiddleware(this.context(purpose), awsUnits) as never, {
      step: "initialize",
      name: "freelensCloudGate",
      priority: "high",
    });
    this.clients.set(id, client);

    return client;
  }

  async eks(purpose: CloudPurpose) {
    const { EKSClient } = await (this.dependencies.loadEks ?? loadEks)();

    return this.client(purpose, "eks", (config) => new EKSClient(config as never));
  }

  /**
   * One action of the EC2 Query API, signed with the cluster's credentials. The EC2 SDK client is
   * tens of megabytes for the one read the posture checks make, so it is sent without it.
   */
  async ec2Query(purpose: CloudPurpose, action: string, params: Readonly<Record<string, string>>) {
    const [{ SignatureV4 }, { Hash }] = await Promise.all([
      import("@smithy/signature-v4"),
      import("@smithy/hash-node"),
    ]);
    const hostname = ec2Host(this.target.region);
    const body = new URLSearchParams({ Action: action, Version: "2016-11-15", ...params }).toString();

    this.signerCredentials ??= memoized(this.credentials, this.dependencies.now ?? Date.now);

    const signer = new SignatureV4({
      service: "ec2",
      region: this.target.region,
      credentials: this.signerCredentials as never,
      sha256: Hash.bind(null, "sha256") as never,
    });

    return this.dependencies.gate.call(
      this.context(purpose),
      findAwsQueryOperation("ec2", action),
      `ec2:${action}`,
      async () => {
        const signed = (await signer.sign({
          method: "POST",
          protocol: "https:",
          hostname,
          path: "/",
          query: {},
          headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", host: hostname },
          body,
        } as never)) as unknown as AwsHttpRequest;
        const response = await this.dependencies.fetch(`https://${hostname}/`, {
          method: "POST",
          headers: Object.fromEntries(Object.entries(signed.headers).filter(([name]) => name.toLowerCase() !== "host")),
          body,
        });
        const parsed = await parseXml(textOf(response));

        if (response.status >= 400) {
          const error = parsed?.Response?.Errors?.Error ?? {};

          throw new AwsQueryError(
            String(error.Code ?? `HTTP${response.status}`),
            String(error.Message ?? ""),
            response.status,
          );
        }

        return parsed[`${action}Response`] as Record<string, any>;
      },
    );
  }

  destroy() {
    for (const client of this.clients.values()) client.destroy?.();
    this.clients.clear();
    this.signerCredentials = undefined;
  }
}

export const isUnavailableError = (error: unknown): error is CloudUnavailableError =>
  error instanceof CloudUnavailableError;
