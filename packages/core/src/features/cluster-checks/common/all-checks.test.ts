/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { builtinChecks, runChecks, runChecksDetailed, runChecksSliced } from "./all-checks";
import { isValidCronSchedule } from "./checks/workloads";
import { CheckGovernor } from "./custom/check-governor";
import { customCheckDefinition } from "./custom/custom-check-definition";
import { parseCustomChecks } from "./custom/parse-custom-checks";
import { matchesSelector } from "./label-selector";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs } from "./finding";

const now = Date.parse("2026-12-01T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const object = (
  kind: string,
  name: string,
  fields: {
    namespace?: string;
    labels?: Record<string, string>;
    spec?: unknown;
    status?: unknown;
    created?: string;
    extra?: object;
  } = {},
) =>
  ({
    kind,
    metadata: {
      name,
      namespace: fields.namespace ?? "default",
      uid: `${kind}-${name}`,
      labels: fields.labels,
      creationTimestamp: fields.created ?? ago(60),
    },
    selfLink: `/api/${kind}/${name}`,
    spec: fields.spec,
    status: fields.status,
    ...fields.extra,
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
  now,
  ...given,
});

const found = (given: Partial<CheckInputs>) =>
  runChecks(inputs(given)).map((f) => `${f.checkId} ${f.name}: ${f.message}`);

const runningPod = (name: string, labels: Record<string, string>) =>
  object("Pod", name, { labels, status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] } });

describe("cluster checks", () => {
  it("have unique ids and a remedy each", () => {
    expect(new Set(builtinChecks.map((check) => check.id)).size).toBe(builtinChecks.length);
    expect(builtinChecks.every((check) => check.remedy.length > 20)).toBe(true);
  });

  it("find nothing in a healthy namespace", () => {
    expect(
      found({
        pods: [runningPod("web-1", { app: "web" })],
        services: [object("Service", "web", { spec: { selector: { app: "web" } } })],
      }),
    ).toEqual([]);
  });

  it("find containers that cannot start, init containers too", () => {
    const pod = object("Pod", "api", {
      status: {
        phase: "Pending",
        initContainerStatuses: [
          { name: "migrate", state: { waiting: { reason: "ImagePullBackOff", message: "not found" } } },
        ],
        containerStatuses: [
          { name: "api", state: { waiting: { reason: "CrashLoopBackOff" } } },
          { name: "ok", state: { waiting: { reason: "PodInitializing" } } },
        ],
      },
    });

    expect(found({ pods: [pod] })).toEqual([
      "pod-container-failing api: Container migrate: ImagePullBackOff: not found",
      "pod-container-failing api: Container api: CrashLoopBackOff",
    ]);
  });

  it("finds an unschedulable pod and a pod long unready, not one just started", () => {
    const pending = object("Pod", "big", {
      status: {
        phase: "Pending",
        conditions: [{ type: "PodScheduled", status: "False", message: "0/3 nodes: Insufficient memory" }],
      },
    });
    const unready = (name: string, since: number) =>
      object("Pod", name, {
        status: {
          phase: "Running",
          conditions: [{ type: "Ready", status: "False", lastTransitionTime: ago(since) }],
          containerStatuses: [{ name: "app", ready: false }],
        },
      });

    expect(found({ pods: [pending, unready("slow", 10), unready("starting", 1)] })).toEqual([
      "pod-unschedulable big: 0/3 nodes: Insufficient memory",
      "pod-not-ready slow: Not ready for over 5 minutes: app",
    ]);
  });

  it("finds a container killed for its memory in the last day, saying when, and not an old one", () => {
    const pod = (name: string, finishedAt: string) =>
      object("Pod", name, {
        status: {
          phase: "Running",
          containerStatuses: [{ name: "redis", lastState: { terminated: { reason: "OOMKilled", finishedAt } } }],
        },
      });
    const findings = runChecks(inputs({ pods: [pod("cache", ago(180)), pod("old", ago(14 * 24 * 60))] }));

    expect(findings.map((f) => `${f.name}: ${f.message}`)).toEqual([
      "cache: Container redis was killed for running out of memory 3 h ago",
    ]);
    // The same OOM keeps its evidence as it ages; the next one has other evidence.
    expect(findings[0].evidence).toBe(`redis ${ago(180)}`);
  });

  it("names the workload a pod belongs to", () => {
    const pod = {
      kind: "Pod",
      selfLink: "/p/web-7d9f-abcde",
      metadata: {
        name: "web-7d9f-abcde",
        namespace: "default",
        uid: "p1",
        labels: { "pod-template-hash": "7d9f" },
        ownerReferences: [{ kind: "ReplicaSet", name: "web-7d9f", controller: true }],
      },
      status: { phase: "Pending", conditions: [{ type: "PodScheduled", status: "False", message: "no room" }] },
    } as unknown as KubeObject;

    expect(runChecks(inputs({ pods: [pod] }))[0].owner).toEqual({ kind: "Deployment", name: "web" });
  });

  it("finds Services that select no pods, but not headless-free ExternalName ones", () => {
    expect(
      found({
        pods: [
          runningPod("web-1", { app: "web" }),
          object("Pod", "api-elsewhere", { namespace: "other", labels: { app: "api" }, status: { phase: "Running" } }),
        ],
        services: [
          object("Service", "api", { spec: { selector: { app: "api" } } }),
          object("Service", "ext", { spec: { type: "ExternalName", selector: { app: "none" } } }),
          object("Service", "manual", { spec: {} }),
        ],
      }),
    ).toEqual(["service-no-pods api: No pod matches app=api"]);
  });

  it("looks for a Service's pods in its own namespace only", () => {
    expect(
      found({
        pods: [object("Pod", "web-1", { namespace: "other", labels: { app: "web" }, status: { phase: "Running" } })],
        services: [object("Service", "web", { spec: { selector: { app: "web" } } })],
      }),
    ).toEqual(["service-no-pods web: No pod matches app=web"]);
  });

  it("finds Ingress backends and classes that do not exist", () => {
    const ingress = object("Ingress", "site", {
      spec: {
        ingressClassName: "nginx",
        defaultBackend: { service: { name: "fallback" } },
        rules: [
          { http: { paths: [{ backend: { service: { name: "web" } } }, { backend: { service: { name: "gone" } } }] } },
        ],
      },
    });

    expect(
      found({
        ingresses: [ingress],
        services: [object("Service", "web", {}), object("Service", "fallback", {})],
        ingressClasses: [object("IngressClass", "traefik", { namespace: undefined })],
      }),
    ).toEqual([
      "ingress-missing-service site: Service gone does not exist",
      "ingress-missing-class site: IngressClass nginx does not exist",
    ]);
  });

  it("says nothing of Ingress classes when it may list none", () => {
    const ingress = object("Ingress", "site", { spec: { ingressClassName: "nginx" } });

    expect(found({ ingresses: [ingress] })).toEqual([]);
  });

  it("finds a stuck or unavailable Deployment, not one scaled to zero", () => {
    const deployment = (name: string, replicas: number, conditions: unknown[]) =>
      object("Deployment", name, { spec: { replicas }, status: { conditions } });

    expect(
      found({
        deployments: [
          deployment("stuck", 3, [{ type: "Progressing", status: "False", reason: "ProgressDeadlineExceeded" }]),
          deployment("down", 2, [
            { type: "Available", status: "False", message: "Deployment does not have minimum availability." },
          ]),
          deployment("off", 0, [{ type: "Available", status: "False" }]),
        ],
      }),
    ).toEqual([
      "deployment-unavailable down: Deployment does not have minimum availability.",
      "deployment-unavailable stuck: ProgressDeadlineExceeded",
    ]);
  });

  it("finds a StatefulSet without its Service, a broken or suspended CronJob, and a missing HPA target", () => {
    expect(
      found({
        statefulSets: [object("StatefulSet", "db", { spec: { serviceName: "db-headless" } })],
        cronJobs: [
          object("CronJob", "nightly", { spec: { schedule: "0 2 * *" } }),
          object("CronJob", "paused", { spec: { schedule: "@hourly", suspend: true } }),
        ],
        horizontalPodAutoscalers: [
          object("HorizontalPodAutoscaler", "web", { spec: { scaleTargetRef: { kind: "Deployment", name: "web" } } }),
        ],
      }),
    ).toEqual([
      'cronjob-invalid-schedule nightly: Schedule "0 2 * *" is not valid',
      "hpa-missing-target web: Deployment web does not exist",
      "statefulset-missing-service db: Service db-headless does not exist",
      "cronjob-suspended paused: Suspended",
    ]);
  });

  it("finds a claim pending for a while, not one just made", () => {
    expect(
      found({
        persistentVolumeClaims: [
          object("PersistentVolumeClaim", "data", { spec: { storageClassName: "fast" }, status: { phase: "Pending" } }),
          object("PersistentVolumeClaim", "new", { status: { phase: "Pending" }, created: ago(1) }),
        ],
      }),
    ).toEqual(["pvc-pending data: Pending, class fast"]);
  });

  it("finds disruption budgets that select no pod or allow no eviction", () => {
    expect(
      found({
        pods: [runningPod("web-1", { app: "web" })],
        podDisruptionBudgets: [
          object("PodDisruptionBudget", "web", {
            spec: { selector: { matchLabels: { app: "web" } } },
            status: { expectedPods: 1, disruptionsAllowed: 0 },
          }),
          object("PodDisruptionBudget", "ghost", { spec: { selector: { matchLabels: { app: "ghost" } } } }),
        ],
      }),
    ).toEqual(["pdb-no-pods ghost: Selects no pod", "pdb-blocks-evictions web: 0 of 1 pods may be evicted"]);
  });

  it("finds an admission webhook whose Service is gone, critical only when it fails closed", () => {
    const findings = runChecks(
      inputs({
        validatingWebhookConfigurations: [
          object("ValidatingWebhookConfiguration", "policy", {
            namespace: undefined,
            extra: {
              webhooks: [
                { name: "check.example.com", clientConfig: { service: { namespace: "gk", name: "webhook" } } },
                {
                  name: "soft.example.com",
                  failurePolicy: "Ignore",
                  clientConfig: { service: { namespace: "gk", name: "webhook" } },
                },
              ],
            },
          }),
        ],
      }),
    );

    expect(findings.map((f) => [f.severity, f.message])).toEqual([
      ["critical", "Webhook check.example.com: Service gk/webhook does not exist (failurePolicy Fail)"],
      ["warning", "Webhook soft.example.com: Service gk/webhook does not exist (failurePolicy Ignore)"],
    ]);
  });

  it("finds unready nodes and nodes under pressure, most severe first", () => {
    const node = (name: string, conditions: unknown[]) =>
      object("Node", name, { namespace: undefined, status: { conditions } });

    expect(
      runChecks(
        inputs({
          nodes: [
            node("a", [
              { type: "Ready", status: "True" },
              { type: "DiskPressure", status: "True", message: "disk full" },
            ]),
            node("b", [{ type: "Ready", status: "Unknown", message: "Kubelet stopped posting node status." }]),
          ],
        }),
      ).map((f) => `${f.severity} ${f.name}: ${f.message}`),
    ).toEqual(["critical b: Kubelet stopped posting node status.", "warning a: DiskPressure: disk full"]);
  });
});

describe("label selectors", () => {
  it.each([
    [{ matchLabels: { app: "web" } }, { app: "web", tier: "x" }, true],
    [{ matchLabels: { app: "web" } }, { app: "api" }, false],
    [{ matchExpressions: [{ key: "env", operator: "In", values: ["prod", "staging"] }] }, { env: "prod" }, true],
    [{ matchExpressions: [{ key: "env", operator: "NotIn", values: ["prod"] }] }, {}, true],
    [{ matchExpressions: [{ key: "env", operator: "Exists" }] }, {}, false],
    [{ matchExpressions: [{ key: "env", operator: "DoesNotExist" }] }, { env: "x" }, false],
    [{}, { anything: "x" }, true],
  ])("%j against %j is %s", (selector, labels, expected) => {
    expect(matchesSelector(selector, labels)).toBe(expected);
  });
});

describe("cron schedules", () => {
  it.each(["*/5 * * * *", "0 2 * * 1-5", "@daily", "CRON_TZ=Europe/Berlin 0 9 * * MON", "0 0 1,15 * ?"])(
    "accepts %s",
    (s) => {
      expect(isValidCronSchedule(s)).toBe(true);
    },
  );

  it.each(["0 2 * *", "every day", "@sometimes", "* * * * * *"])("refuses %s", (s) => {
    expect(isValidCronSchedule(s)).toBe(false);
  });
});

describe("running the checks sliced", () => {
  it("finds what a run at once finds, and gives the event loop turns", async () => {
    const given = inputs({
      pods: [
        object("Pod", "big", {
          status: { phase: "Pending", conditions: [{ type: "PodScheduled", status: "False", message: "no room" }] },
        }),
      ],
      services: [object("Service", "api", { spec: { selector: { app: "api" } } })],
    });
    let turns = 0;
    const sliced = await runChecksSliced(given, builtinChecks, async () => {
      turns++;
    });

    expect(sliced.findings).toEqual(runChecksDetailed(given, builtinChecks).findings);
    expect([...sliced.stats.keys()]).toEqual(builtinChecks.map((check) => check.id));
    expect(turns).toBeGreaterThanOrEqual(1);
  });
});

describe("a check that throws", () => {
  it("is reported as an error and costs no finding of the others", () => {
    const throwing = {
      id: "throws",
      title: "Throws",
      severity: "info" as const,
      remedy: "",
      run: () => {
        throw new Error("boom");
      },
    };
    const given = inputs({
      nodes: [object("Node", "n1", { status: { conditions: [{ type: "Ready", status: "False" }] } })],
    });
    const { findings, stats } = runChecksDetailed(given, [throwing, ...builtinChecks]);

    expect(findings.some((finding) => finding.checkId === "node-not-ready")).toBe(true);
    expect(stats.get("throws")).toMatchObject({ errorCount: 1, errors: ["boom"] });
  });
});

describe("a check that stops before the end of its objects", () => {
  const stopping = {
    id: "stops",
    title: "Stops",
    severity: "info" as const,
    remedy: "",
    run: (
      _inputs: CheckInputs,
      _finding: unknown,
      _reportError?: unknown,
      reportStopped?: (reason: string) => void,
    ) => {
      reportStopped?.("stopped: read more than 10 related objects in one run");

      return [];
    },
  };

  it("says so in its stats, and a check that runs to the end does not", () => {
    const { stats } = runChecksDetailed(inputs({}), [stopping as never, builtinChecks[0]]);

    expect(stats.get("stops")?.stopped).toBe("stopped: read more than 10 related objects in one run");
    expect(stats.get(builtinChecks[0].id)).not.toHaveProperty("stopped");
  });
});

describe("checks of the user that keep running over their budget", () => {
  const text = `apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: slow
spec:
  title: Slow
  severity: warning
  remedy: Make it cheaper.
  resources: [Pod]
  related: [Pod]
  problem: related.Pod.exists(p, p.metadata.name == object.metadata.name + "-x")
`;
  const slow = () => {
    const [spec] = parseCustomChecks(text).checks;

    return customCheckDefinition(spec, { type: "local", file: "slow.yaml" }, { steps: 10 });
  };
  const pods = Array.from({ length: 50 }, (_, index) => object("Pod", `pod-${index}`));
  const given = { ...inputs({ pods }), objectsOf: () => pods } as CheckInputs;

  it("a check stopped twice is skipped on the next run and named paused", async () => {
    const governor = new CheckGovernor();
    const check = slow();
    const results = [];

    for (let run = 0; run < 3; run++) {
      results.push(await runChecksSliced(given, [check], async () => {}, governor));
    }

    expect(results[0].stats.get(check.id)?.stopped).toMatch(/^stopped/);
    expect(results[1].stats.get(check.id)?.stopped).toMatch(/^stopped/);
    expect(results[2].stats.get(check.id)).toMatchObject({ ms: 0, stopped: "paused: stopped 2 runs in a row" });
  });
});
