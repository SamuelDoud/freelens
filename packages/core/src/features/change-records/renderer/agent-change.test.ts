/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAgentChange } from "./agent-change";
import { ChangePipeline } from "./change-pipeline";
import { scaleChange } from "./requests";
import { fakeApiServer } from "./test-utils/fake-api-server";

import type { ChangeRecord } from "../common/change-record";
import type { Lock } from "../common/locks";
import type { AgentChangeDependencies } from "./agent-change";

const now = Date.parse("2026-01-02T10:00:00Z");
const path = "/apis/apps/v1/namespaces/shop/deployments/web";
const via = { kind: "agent", provider: "claude", model: "opus", chatId: "chat-1" } as const;

describe("an agent's change", () => {
  let server: ReturnType<typeof fakeApiServer>;
  let records: ChangeRecord[];
  let locks: Lock[];
  let locksFailure: string | undefined;
  let dependencies: AgentChangeDependencies;

  beforeEach(() => {
    server = fakeApiServer();
    server.put(path, {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "web", namespace: "shop" },
      spec: { replicas: 2 },
    });
    records = [];
    locks = [];
    locksFailure = undefined;

    const pipeline = new ChangePipeline({
      kube: server.kube,
      actor: async () => ({ username: "sam", source: "api-server" }),
      host: async () => "laptop",
      locks: async () => {
        if (locksFailure) throw new Error(locksFailure);

        return locks;
      },
      holdLock: async () => async () => {},
      record: async (record) => void records.push(record),
      ask: async () => true,
      now: () => now,
      newId: () => "r1",
    });

    dependencies = {
      pipeline,
      actor: async () => ({ username: "sam", source: "api-server" }),
      host: async () => "laptop",
      holdLock: vi.fn(async () => async () => {}),
      approve: vi.fn(async () => ({ approved: true, asked: true, decidedAt: "2026-01-02T10:00:05.000Z" })),
    };
  });

  const request = (replicas: number) => ({
    ...scaleChange({ ...server.objects.get(path)!, selfLink: path } as never, replicas, 2),
    seenResourceVersion: undefined,
    via,
  });

  it("does not go ahead when the locks could not be read, unless the user said to", async () => {
    locksFailure = "leases is forbidden";

    const refused = await runAgentChange(dependencies, request(3), { overrideLock: false });

    expect(refused.ok).toBe(false);
    expect(refused.text).toMatch(/could not check whether the object is locked/);
    expect(dependencies.approve).not.toHaveBeenCalled();
    expect(server.objects.get(path)?.spec.replicas).toBe(2);

    const forced = await runAgentChange(dependencies, request(3), { overrideLock: true });

    expect(forced.ok).toBe(true);
    expect(dependencies.approve).toHaveBeenCalledWith(expect.any(String), expect.anything(), true);
  });

  it("asks the user with the dry run and diff, and records who approved it", async () => {
    const result = await runAgentChange(dependencies, request(3), { overrideLock: false });

    expect(result.ok).toBe(true);
    expect(result.text).toMatch(/^Done: Scale Deployment shop\/web from 2 to 3 replicas\. Allowed by admission/);
    expect(dependencies.approve).toHaveBeenCalledWith(
      "Scale Deployment shop/web from 2 to 3 replicas",
      expect.objectContaining({ dryRun: { result: "allowed" }, diff: expect.stringContaining("+  replicas: 3") }),
      false,
    );
    expect(records[0]).toMatchObject({
      via,
      approvedBy: "sam",
      approvedAt: "2026-01-02T10:00:05.000Z",
      approval: "asked",
      outcome: { result: "succeeded" },
    });
    expect(dependencies.holdLock).toHaveBeenCalledWith(expect.objectContaining({ kind: "Deployment", name: "web" }), {
      user: "sam",
      via: "claude-code",
      host: "laptop",
      chatId: "chat-1",
    });
  });

  it("stops at someone else's lock and tells the model to ask the user", async () => {
    locks = [
      {
        leaseName: "l",
        leaseNamespace: "shop",
        scope: "namespace",
        target: { kind: "Namespace", name: "shop" },
        holderIdentity: "alex on desk",
        holder: { user: "alex", via: "user", host: "desk" },
        reason: "Upgrading",
        automatic: false,
        acquiredAt: now,
        renewedAt: now,
        expiresAt: now + 60_000,
      },
    ];

    const stopped = await runAgentChange(dependencies, request(3), { overrideLock: false });

    expect(stopped.ok).toBe(false);
    expect(stopped.text).toMatch(/alex on desk locked namespace shop \(Upgrading\)/);
    expect(stopped.text).toMatch(/overrideLock: true/);
    expect(dependencies.approve).not.toHaveBeenCalled();
    expect(records[0].outcome.result).toBe("cancelled");

    const overridden = await runAgentChange(dependencies, request(3), { overrideLock: true });

    expect(overridden.ok).toBe(true);
    expect(dependencies.approve).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ locks: [expect.any(String)] }),
      true,
    );
  });

  it("gives a denied dry run back to the model without asking the user", async () => {
    server.deny((_, object) => (object?.spec?.replicas > 5 ? "replicas must be at most 5" : undefined));

    const result = await runAgentChange(dependencies, request(8), { overrideLock: false });

    expect(result).toEqual({
      ok: false,
      text: expect.stringMatching(
        /denied the change in a dry run:\n.*\nBEGIN-CLUSTER-DATA-(\w+)\nreplicas must be at most 5\nEND-CLUSTER-DATA-\1\nAdjust/s,
      ),
    });
    expect(dependencies.approve).not.toHaveBeenCalled();
    expect(records[0].outcome.result).toBe("failed");
  });

  it("records a rejection", async () => {
    vi.mocked(dependencies.approve).mockResolvedValue({ approved: false, asked: true });

    const result = await runAgentChange(dependencies, request(3), { overrideLock: false });

    expect(result.ok).toBe(false);
    expect(records[0].outcome).toEqual({ result: "cancelled", message: "Rejected by the user" });
    expect(server.objects.get(path)?.spec.replicas).toBe(2);
  });

  it("makes no change of a stopped turn, and records why", async () => {
    vi.mocked(dependencies.approve).mockResolvedValue({ approved: false, asked: false, stopped: true });

    const result = await runAgentChange(dependencies, request(3), { overrideLock: false });

    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/stopped the agent/);
    expect(records[0].outcome).toEqual({ result: "cancelled", message: "Stopped: the agent was stopped" });
    expect(server.objects.get(path)?.spec.replicas).toBe(2);
  });

  it("does not make a change that meets a newer version than the one approved, and says what changed", async () => {
    vi.mocked(dependencies.approve).mockImplementation(async () => {
      server.touch(path, (object) => ({ ...object, spec: { replicas: 4 } }));

      return { approved: true, asked: true };
    });

    const result = await runAgentChange(dependencies, request(3), { overrideLock: false });

    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/changed after the change was approved/);
    expect(result.text).toContain("+  replicas: 4");
    expect(server.objects.get(path)?.spec.replicas).toBe(4);
    expect(records[0].outcome.result).toBe("conflict");
  });
});
