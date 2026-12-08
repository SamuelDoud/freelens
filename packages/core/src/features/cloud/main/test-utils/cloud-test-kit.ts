/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultCloudPreferences } from "../../common/preferences";
import { CloudGate } from "../cloud-gate";
import { CloudUsage } from "../cloud-usage";

import type { CloudPreferences } from "../../common/preferences";
import type { CloudUsageState } from "../../common/state";
import type { CloudFetch, CloudRequestInit, CloudResponse } from "../cloud-fetch";
import type { CloudMonthUsage } from "../cloud-usage";

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface FakeRoute {
  readonly method: string;
  readonly url: RegExp;
  /** For an AWS JSON API: the operation of the X-Amz-Target header. */
  readonly target?: string;
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** A fixture's text, or what to answer from the request. */
  readonly body: string | ((request: RecordedRequest) => string);
}

/** A cloud fetch that answers from recorded responses, and remembers every request it was given. */
export const fakeCloudFetch = (routes: readonly FakeRoute[]) => {
  const requests: RecordedRequest[] = [];
  const fetch: CloudFetch = async (url: string, init: CloudRequestInit): Promise<CloudResponse> => {
    const body =
      init.body === undefined
        ? undefined
        : typeof init.body === "string"
          ? init.body
          : new TextDecoder().decode(init.body);
    const request: RecordedRequest = {
      method: init.method.toUpperCase(),
      url,
      headers: Object.fromEntries(
        Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
      ),
      ...(body !== undefined ? { body } : {}),
    };

    requests.push(request);

    const route = routes.find(
      (each) =>
        each.method === request.method &&
        each.url.test(url) &&
        (each.target === undefined || request.headers["x-amz-target"]?.endsWith(`.${each.target}`)),
    );

    if (!route) {
      return {
        status: 404,
        headers: { "content-type": "application/json", "x-amzn-errortype": "ResourceNotFoundException" },
        body: new TextEncoder().encode(JSON.stringify({ message: `No fixture for ${request.method} ${url}` })),
      };
    }

    const text = typeof route.body === "string" ? route.body : route.body(request);

    return {
      status: route.status ?? 200,
      headers: { "content-type": "application/json", ...route.headers },
      body: new TextEncoder().encode(text),
    };
  };

  return { fetch, requests };
};

export const fixture = (directory: string, name: string) => readFileSync(join(directory, "__fixtures__", name), "utf8");

/** The cost guard and inventory over a month kept in memory. */
export const memoryUsage = (
  options: {
    preferences?: () => CloudPreferences;
    now?: () => number;
    nodes?: Record<string, number>;
    months?: Map<string, CloudMonthUsage>;
  } = {},
) => {
  const months = options.months ?? new Map<string, CloudMonthUsage>();
  const notices: { text: string; level: string }[] = [];
  const published: CloudUsageState[] = [];
  const usage = new CloudUsage({
    preferences: options.preferences ?? (() => defaultCloudPreferences),
    nodesOf: (clusterId) => options.nodes?.[clusterId] ?? 0,
    store: {
      load: async (month) => (months.has(month) ? structuredClone(months.get(month)) : undefined),
      save: async (month, value) => {
        months.set(month, structuredClone(value));
      },
      removeBefore: async (month) => {
        for (const key of [...months.keys()]) if (key < month) months.delete(key);
      },
    },
    now: options.now ?? (() => Date.now()),
    notify: (text, level) => notices.push({ text, level }),
    publish: (state) => published.push(state),
    logWarn: () => {},
    saveDelayMs: 0,
    publishIntervalMs: 0,
  });

  return { usage, months, notices, published };
};

/** A gate over an in-memory usage, with the settings and the cluster switches the test gives. */
export const testGate = (
  options: {
    preferences?: () => CloudPreferences;
    clusterOff?: (clusterId: string) => boolean;
    now?: () => number;
    nodes?: Record<string, number>;
  } = {},
) => {
  const kit = memoryUsage(options);
  const gate = new CloudGate({
    preferences: options.preferences ?? (() => defaultCloudPreferences),
    clusterSwitchedOff: options.clusterOff ?? (() => false),
    usage: kit.usage,
    now: options.now ?? (() => Date.now()),
  });

  return { gate, ...kit };
};

/** The SDK's credential providers, all handing out the same static keys: for tests that are not about credentials. */
export const staticCredentialProviders = (accessKeyId = "AKIDEXAMPLE") => {
  const credentials = async () => ({ accessKeyId, secretAccessKey: "secret-for-tests" });

  return async () =>
    ({
      fromIni: () => credentials,
      fromEnv: () => credentials,
      createCredentialChain: () => credentials,
      fromTemporaryCredentials: () => credentials,
    }) as never;
};
