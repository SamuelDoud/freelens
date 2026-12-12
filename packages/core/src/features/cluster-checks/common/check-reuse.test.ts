/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { builtinChecks, runChecksDetailed, runChecksSliced } from "./all-checks";
import { CheckReuse, sameInput } from "./check-reuse";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, CheckInputs } from "./finding";

const now = Date.parse("2026-12-01T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const object = (
  kind: string,
  name: string,
  fields: { labels?: Record<string, string>; spec?: unknown; status?: unknown } = {},
) =>
  ({
    kind,
    metadata: {
      name,
      namespace: "default",
      uid: `${kind}-${name}`,
      labels: fields.labels,
      creationTimestamp: ago(600),
    },
    selfLink: `/api/${kind}/${name}`,
    spec: fields.spec,
    status: fields.status,
  }) as unknown as KubeObject;

const inputs = (given: Partial<CheckInputs>): CheckInputs => ({
  pods: [],
  services: [],
  ingresses: [],
  ingressClasses: [],
  persistentVolumeClaims: [],
  nodes: [],
  deployments: [],
  statefulSets: [],
  cronJobs: [],
  horizontalPodAutoscalers: [],
  podDisruptionBudgets: [],
  networkPolicies: [],
  validatingWebhookConfigurations: [],
  mutatingWebhookConfigurations: [],
  configMaps: [],
  secrets: [],
  daemonSets: [],
  loaded: new Set(),
  objectsOf: () => [],
  now,
  ...given,
});

const counting = (id: string, run: CheckDefinition["run"]) => {
  const check = { id, title: id, severity: "warning", remedy: "", runs: 0, run: () => [] } as CheckDefinition & {
    runs: number;
  };

  return Object.assign(check, {
    run: (...args: Parameters<CheckDefinition["run"]>) => {
      check.runs += 1;

      return run(...args);
    },
  });
};

const noYield = async () => {};

const pod = (name: string, status: unknown = { phase: "Running" }) => object("Pod", name, { status });
const node = (name: string, heartbeat: string) =>
  object("Node", name, { status: { conditions: [{ type: "Ready", status: "True", lastHeartbeatTime: heartbeat }] } });

describe("CheckReuse", () => {
  it("runs a check over the pods again only when the pods change, not the nodes or the clock", async () => {
    const reuse = new CheckReuse();
    const check = counting("pods", ({ pods }, finding) => pods.map((each) => finding(each, "seen")));
    const pods = [pod("a"), pod("b")];

    const first = await runChecksSliced(
      inputs({ pods, nodes: [node("n", ago(1))] }),
      [check],
      noYield,
      undefined,
      reuse,
    );
    const second = await runChecksSliced(
      inputs({ pods: [...pods], nodes: [node("n", ago(0))], now: now + 60_000 }),
      [check],
      noYield,
      undefined,
      reuse,
    );

    expect(check.runs).toBe(1);
    expect(second.findings).toEqual(first.findings);

    await runChecksSliced(inputs({ pods: [pods[0], pod("b")], now: now + 60_000 }), [check], noYield, undefined, reuse);

    expect(check.runs).toBe(2);
  });

  it("runs a check that read the clock again when the clock moves", async () => {
    const reuse = new CheckReuse();
    const check = counting("clock", (given) => (given.now > now ? [] : []));

    await runChecksSliced(inputs({}), [check], noYield, undefined, reuse);
    await runChecksSliced(inputs({}), [check], noYield, undefined, reuse);
    await runChecksSliced(inputs({ now: now + 60_000 }), [check], noYield, undefined, reuse);

    expect(check.runs).toBe(2);
  });

  it("runs a check again that sat out a run, as its inputs may have changed meanwhile", async () => {
    const reuse = new CheckReuse();
    const check = counting("pods", ({ pods }) => (pods.length ? [] : []));
    const other = counting("other", () => []);
    const pods = [pod("a")];

    await runChecksSliced(inputs({ pods }), [check, other], noYield, undefined, reuse);
    await runChecksSliced(inputs({ pods: [pod("changed")] }), [other], noYield, undefined, reuse);
    await runChecksSliced(inputs({ pods: [pod("changed")] }), [check, other], noYield, undefined, reuse);

    expect(check.runs).toBe(2);
  });

  it("follows the kinds a check asks objectsOf for", async () => {
    const reuse = new CheckReuse();
    const gateways = [object("Gateway", "g")];
    const ref = { kind: "Gateway", apiVersion: "gateway.networking.k8s.io/v1" };
    const check = counting("gateways", (given) => (given.objectsOf?.(ref) ?? []).map(() => []).flat());
    const withGateways = (list: KubeObject[]) =>
      inputs({ objectsOf: (asked) => (asked.kind === "Gateway" ? list.slice() : []) });

    await runChecksSliced(withGateways(gateways), [check], noYield, undefined, reuse);
    await runChecksSliced(withGateways(gateways), [check], noYield, undefined, reuse);
    expect(check.runs).toBe(1);

    await runChecksSliced(withGateways([object("Gateway", "g")]), [check], noYield, undefined, reuse);
    expect(check.runs).toBe(2);
  });

  it("always runs the checks of the user, and never reuses a run that was stopped", async () => {
    const reuse = new CheckReuse();
    const custom = Object.assign(
      counting("custom", () => []),
      { spec: {} as CheckDefinition["spec"] },
    );
    const stopping = counting("stopping", (_inputs, _finding, _error, stop) => {
      stop?.("over budget");

      return [];
    });

    for (let i = 0; i < 3; i++) {
      await runChecksSliced(inputs({}), [custom, stopping], noYield, undefined, reuse);
    }

    expect(custom.runs).toBe(3);
    expect(stopping.runs).toBe(3);
  });

  it("finds with the built-in checks what a full run finds, while objects and the clock change", async () => {
    const reuse = new CheckReuse();
    const oom = (finishedAt: string) =>
      pod("oom", {
        phase: "Running",
        containerStatuses: [{ name: "app", lastState: { terminated: { reason: "OOMKilled", finishedAt } } }],
      });
    const notReady = pod("not-ready", {
      phase: "Running",
      conditions: [{ type: "Ready", status: "False", lastTransitionTime: ago(3) }],
    });
    const steady = [pod("a"), pod("b")];
    const steps: CheckInputs[] = [
      inputs({ pods: steady, nodes: [node("n", ago(1))] }),
      inputs({ pods: steady, nodes: [node("n", ago(0))], now: now + 60_000 }),
      inputs({ pods: [...steady, notReady], now: now + 60_000 }),
      // Not ready for over five minutes now, with no object changed.
      inputs({ pods: [...steady, notReady], now: now + 3 * 60_000 }),
      inputs({ pods: [...steady, notReady, oom(ago(60 * 23))], now: now + 3 * 60_000 }),
      // The OOM falls out of the last day as the clock moves.
      inputs({ pods: [...steady, notReady, oom(ago(60 * 23))], now: now + 2 * 60 * 60_000 }),
      inputs({ pods: steady, now: now + 2 * 60 * 60_000 }),
    ];
    const describe = (result: Awaited<ReturnType<typeof runChecksSliced>>) =>
      result.findings.map((finding) => `${finding.checkId} ${finding.name}: ${finding.message}`);

    for (const step of steps) {
      expect(describe(await runChecksSliced(step, builtinChecks, noYield, undefined, reuse))).toEqual(
        describe(runChecksDetailed(step, builtinChecks)),
      );
    }
  });

  it("reuses the pod checks while no pod is in a state the clock matters for", async () => {
    const reuse = new CheckReuse();
    const ids = ["pod-not-ready", "pod-oom-killed"];
    const watched = builtinChecks
      .filter((check) => ids.includes(check.id))
      .map((check) => counting(check.id, check.run));
    const pods = [pod("a"), pod("b")];

    await runChecksSliced(inputs({ pods }), watched, noYield, undefined, reuse);
    await runChecksSliced(inputs({ pods, now: now + 60_000 }), watched, noYield, undefined, reuse);

    expect(watched.map((check) => check.runs)).toEqual([1, 1]);
  });
});

describe("CheckReuse with the load-balancer checks", () => {
  it("does not run them again when only the pods change, on a cluster without load balancers", async () => {
    const reuse = new CheckReuse();
    // The readiness gates are on the pods themselves: that check reads every pod.
    const watched = builtinChecks
      .filter((check) => check.id.startsWith("lb-") && check.id !== "lb-readiness-gate-failing")
      .map((check) => counting(check.id, check.run));
    const served = () => false;
    const step = (pods: KubeObject[]) =>
      inputs({ pods, loaded: new Set(["pods", "services", "nodes"]), loadBalancers: { served } });

    await runChecksSliced(step([pod("a")]), watched, noYield, undefined, reuse);
    await runChecksSliced(step([pod("a"), pod("b")]), watched, noYield, undefined, reuse);

    expect(watched.length).toBeGreaterThan(0);
    expect(watched.map((check) => check.runs)).toEqual(watched.map(() => 1));
  });
});

describe("sameInput", () => {
  it("compares lists by their objects, sets by their members and plain objects one level down", () => {
    const a = pod("a");

    expect(sameInput([a], [a])).toBe(true);
    expect(sameInput([a], [pod("a")])).toBe(false);
    expect(sameInput(new Set(["pods"]), new Set(["pods"]))).toBe(true);
    expect(sameInput(new Set(["pods"]), new Set(["nodes"]))).toBe(false);
    expect(sameInput({ cloud: "aws", served: sameInput }, { cloud: "aws", served: sameInput })).toBe(true);
    expect(sameInput({ cloud: "aws" }, { cloud: "gcp" })).toBe(false);
    expect(sameInput(1, 2)).toBe(false);
  });
});
