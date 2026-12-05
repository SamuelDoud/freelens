/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServerTimelineHistory, fetchServerJson, serverTimelinePath } from "./server-history";
import type { Server } from "node:http";

/** A stand-in for the in-cluster Freelens server's timeline endpoint. */
describe("the Freelens server's timeline history", () => {
  let server: Server;
  let baseUrl: string;
  const requests: URL[] = [];
  let status = 200;
  let truncated = false;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost");

      requests.push(url);

      if (url.pathname !== `/prefix${serverTimelinePath}` || status !== 200) {
        response.writeHead(status === 200 ? 404 : status).end();

        return;
      }

      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          entries: [
            {
              id: "rollout:d-1:5",
              time: "2026-12-04T11:32:00Z",
              kind: "rollout",
              severity: "info",
              object: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments" },
              summary: "Revision 5",
              actor: "alice",
              source: "server",
            },
            { id: "broken" },
          ],
          oldest: "2026-11-01T00:00:00Z",
          ...(truncated && { truncated: true }),
        }),
      );
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const address = server.address();

    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/prefix/`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const history = () =>
    createServerTimelineHistory(
      () => true,
      fetchServerJson(() => baseUrl, fetch),
    );

  it("asks the server with the contract's query and reads its entries", async () => {
    const answer = await history().fetch({
      namespace: "shop",
      kind: "Deployment",
      name: "payments",
      since: "2026-12-04T11:00:00.000Z",
      until: "2026-12-04T12:00:00.000Z",
      limit: 2000,
    });

    expect(Object.fromEntries(requests.at(-1)?.searchParams ?? [])).toEqual({
      namespace: "shop",
      kind: "Deployment",
      name: "payments",
      since: "2026-12-04T11:00:00.000Z",
      until: "2026-12-04T12:00:00.000Z",
      limit: "2000",
    });
    expect(answer.oldest).toBe("2026-11-01T00:00:00Z");
    expect(answer.truncated).toBe(false);
    expect(answer.entries).toMatchObject([{ id: "rollout:d-1:5", actor: "alice", source: "server" }]);
  });

  it("reads that the server cut its answer", async () => {
    truncated = true;

    try {
      expect((await history().fetch({ since: "2026-12-04T11:00:00.000Z", limit: 10 })).truncated).toBe(true);
    } finally {
      truncated = false;
    }
  });

  it("throws with the status when the server does not answer", async () => {
    status = 503;

    try {
      await expect(history().fetch({ since: "2026-12-04T11:00:00.000Z", limit: 10 })).rejects.toMatchObject({
        code: 503,
      });
    } finally {
      status = 200;
    }
  });
});
