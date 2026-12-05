/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readTimelineEntry } from "./timeline-entry";

import type { TimelineHistoryQuery, TimelineHistorySource } from "./collect";
import type { TimelineEntry } from "./timeline-entry";

export const serverTimelinePath = "/freelens/v1/timeline";

/** A GET of a path of the Freelens server, answering its JSON body; throws when it does not answer 2xx. */
export type TimelineServerGet = (path: string, query: Record<string, string>, signal?: AbortSignal) => Promise<unknown>;

export const toServerQuery = (query: TimelineHistoryQuery): Record<string, string> => {
  const params: Record<string, string> = { since: query.since, limit: String(query.limit) };

  if (query.namespace) params.namespace = query.namespace;
  if (query.kind) params.kind = query.kind;
  if (query.name) params.name = query.name;
  if (query.until) params.until = query.until;

  return params;
};

/**
 * The history of the in-cluster Freelens server (`GET /freelens/v1/timeline`), as a source of the
 * timeline. Entries that are not valid are dropped rather than breaking the timeline.
 */
export const createServerTimelineHistory = (
  isAvailable: () => boolean,
  get: TimelineServerGet,
): TimelineHistorySource => ({
  isAvailable,
  fetch: async (query, signal) => {
    const body = (await get(serverTimelinePath, toServerQuery(query), signal)) as Record<string, unknown> | undefined;
    const entries = (Array.isArray(body?.entries) ? body.entries : [])
      .map(readTimelineEntry)
      .filter((entry): entry is TimelineEntry => entry !== undefined);

    return {
      entries,
      oldest: typeof body?.oldest === "string" ? body.oldest : undefined,
      truncated: body?.truncated === true,
    };
  },
});

/** A `TimelineServerGet` over `fetch`, for a server at a base URL. */
export const fetchServerJson =
  (
    baseUrl: () => string,
    fetchImpl: typeof globalThis.fetch,
    init: () => RequestInit = () => ({}),
  ): TimelineServerGet =>
  async (path, query, signal) => {
    // Joined, not resolved: a base URL with a path keeps it.
    const url = new URL(`${baseUrl().replace(/\/+$/, "")}${path}`);

    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    const response = await fetchImpl(url.toString(), { ...init(), signal });

    if (!response.ok) {
      throw Object.assign(new Error(`The Freelens server answered ${response.status}`), { code: response.status });
    }

    return response.json();
  };
