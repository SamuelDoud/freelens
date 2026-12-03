/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ChangeRecord } from "./change-record";

/** A record for tests, with what a test does not care about filled in. */
export const testRecord = (changes: Partial<ChangeRecord> = {}): ChangeRecord => ({
  id: "11111111-2222-3333-4444-555555555555",
  actor: { username: "sam@corp", groups: ["devs"], source: "api-server" },
  via: { kind: "user" },
  target: { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "web", uid: "uid-web" },
  action: "scale",
  summary: "Scale Deployment shop/web from 2 to 3 replicas",
  diff: "@@ -1,1 +1,1 @@\n-replicas: 2\n+replicas: 3",
  dryRun: { result: "allowed" },
  outcome: { result: "succeeded", resourceVersion: "42" },
  startedAt: "2026-01-02T03:04:05.000Z",
  finishedAt: "2026-01-02T03:04:06.000Z",
  ...changes,
});
