/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { ProxyAgent, fetch as undiciFetch } from "undici";

import type { Dispatcher } from "undici";

export interface CloudRequestInit {
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly signal?: AbortSignal;
}

export interface CloudResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** A request to a cloud API: through the system's proxy, with a timeout and a bound on the response. */
export type CloudFetch = (url: string, init: CloudRequestInit) => Promise<CloudResponse>;

export const cloudRequestTimeoutMs = 20_000;
/** A posture or insight response is a few hundred kilobytes at most; a history response a few megabytes. */
export const maxCloudResponseBytes = 16 * 1024 * 1024;

export class CloudResponseTooLargeError extends Error {
  constructor(url: string) {
    super(`The response of ${new URL(url).host} is larger than ${maxCloudResponseBytes / 1024 / 1024} MiB`);
    this.name = "CloudResponseTooLargeError";
  }
}

/** The proxy of a PAC answer ("PROXY host:port; DIRECT"), as a URL; undefined for a direct connection. */
export const proxyUrlOf = (pac: string | undefined): string | undefined => {
  const first = (pac ?? "").split(";")[0].trim();
  const match = /^(PROXY|HTTPS)\s+(\S+)$/i.exec(first);

  if (!match) {
    return undefined;
  }

  return `${match[1].toUpperCase() === "HTTPS" ? "https" : "http"}://${match[2]}`;
};

const readBounded = async (body: ReadableStream<Uint8Array> | null, url: string): Promise<Uint8Array> => {
  if (!body) {
    return new Uint8Array();
  }

  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = body.getReader();

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;

    length += value.length;

    if (length > maxCloudResponseBytes) {
      await reader.cancel().catch(() => {});

      throw new CloudResponseTooLargeError(url);
    }

    chunks.push(value);
  }

  const joined = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }

  return joined;
};

/**
 * Cloud calls take the proxy the system resolves for their URL, as corporate networks need: the
 * same resolution as the rest of the app.
 */
export const createCloudFetch = (resolveProxy: (url: string) => Promise<string | undefined>): CloudFetch => {
  const agents = new Map<string, Dispatcher>();

  const dispatcherFor = async (url: string) => {
    const proxy = proxyUrlOf(await resolveProxy(url).catch(() => undefined));

    if (!proxy) {
      return undefined;
    }

    let agent = agents.get(proxy);

    if (!agent) {
      agent = new ProxyAgent(proxy);
      agents.set(proxy, agent);
    }

    return agent;
  };

  return async (url, init) => {
    const dispatcher = await dispatcherFor(url);
    const signal = AbortSignal.any([AbortSignal.timeout(cloudRequestTimeoutMs), ...(init.signal ? [init.signal] : [])]);
    const response = await undiciFetch(url, {
      method: init.method,
      headers: init.headers ? { ...init.headers } : undefined,
      body: init.body,
      signal,
      ...(dispatcher ? { dispatcher } : {}),
    });
    const headers: Record<string, string> = {};

    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });

    return {
      status: response.status,
      headers,
      body: await readBounded(response.body as ReadableStream<Uint8Array> | null, url),
    };
  };
};

export const textOf = (response: CloudResponse) => new TextDecoder().decode(response.body);
