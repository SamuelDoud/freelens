/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudFetch } from "../cloud-fetch";

/** An HTTP request as the AWS SDK hands it to its HTTP layer. */
export interface AwsHttpRequest {
  readonly method: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly port?: number;
  readonly path: string;
  readonly query?: Readonly<Record<string, string | readonly string[] | null | undefined>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

/** As the SDK escapes a query string when it signs it, so that what is sent is what was signed. */
const escapeUri = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export const queryStringOf = (query: AwsHttpRequest["query"]): string =>
  Object.keys(query ?? {})
    .sort()
    .flatMap((key) => {
      const value = query?.[key];

      if (value === null || value === undefined) {
        return [escapeUri(key)];
      }

      return (Array.isArray(value) ? value : [value as string]).map((each) => `${escapeUri(key)}=${escapeUri(each)}`);
    })
    .join("&");

export const urlOf = (request: Pick<AwsHttpRequest, "protocol" | "hostname" | "port" | "path" | "query">) => {
  const query = queryStringOf(request.query);

  return `${request.protocol}//${request.hostname}${request.port ? `:${request.port}` : ""}${request.path}${query ? `?${query}` : ""}`;
};

// The fetch computes these itself.
const droppedHeaders = new Set(["host", "content-length"]);

export const bodyOf = (request: Pick<AwsHttpRequest, "body">): string | Uint8Array | undefined => {
  const body = request.body;

  if (body === undefined || body === null) {
    return undefined;
  }

  if (typeof body === "string" || body instanceof Uint8Array) {
    return body;
  }

  throw new Error("A streamed request body is not supported for cloud calls");
};

export interface AwsHttpHandler {
  handle: (request: AwsHttpRequest, options?: { abortSignal?: unknown }) => Promise<{ response: unknown }>;
}

/**
 * The HTTP layer of the AWS SDK clients, on the cloud fetch: the system's proxy, a timeout and a
 * bound on the response, as every other cloud call. Responses are small, so they are read whole.
 */
export class CloudFetchHttpHandler implements AwsHttpHandler {
  readonly metadata = { handlerProtocol: "h1" };

  constructor(private readonly fetch: CloudFetch) {}

  async handle(request: AwsHttpRequest, options: { abortSignal?: unknown } = {}) {
    const headers = Object.fromEntries(
      Object.entries(request.headers).filter(([name]) => !droppedHeaders.has(name.toLowerCase())),
    );
    const body = bodyOf(request);
    const signal = options.abortSignal instanceof AbortSignal ? options.abortSignal : undefined;
    const response = await this.fetch(urlOf(request), {
      method: request.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
    });

    // The SDK reads a response by its shape: a status code, headers and a body.
    return { response: { statusCode: response.status, headers: { ...response.headers }, body: response.body } };
  }

  updateHttpClientConfig() {}

  httpHandlerConfigs() {
    return {};
  }

  destroy() {}
}
