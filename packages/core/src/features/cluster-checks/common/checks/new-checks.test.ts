/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecks } from "../all-checks";
import { certificateNotAfter } from "./certificate-expiry";
import { isUnpinnedImage } from "./hygiene";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs, ListName } from "../finding";

// Self-signed test certificates; their keys were thrown away. One expires 2026-12-10 (UTCTime),
// the other 2054-04-19 (GeneralizedTime, for dates from 2050).
const soonCertificate = `-----BEGIN CERTIFICATE-----
MIIBdDCCARmgAwIBAgIUQvWl+EqoPjITpymLLPJQhorm+AowCgYIKoZIzj0EAwIw
DzENMAsGA1UEAwwEc29vbjAeFw0yNjEyMDIxNTUyMDJaFw0yNjEyMTAxNTUyMDJa
MA8xDTALBgNVBAMMBHNvb24wWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQ2SBtN
nks0Z+SsSa/35bWdU8LKKzBqEE+zBJsYPKjV1g72h247zzYBaUAJ77alf1C3/Wpq
qt1+DVkZnefoXyzPo1MwUTAdBgNVHQ4EFgQUxK/XGfDMjjBoyso7cv9r16qiyY4w
HwYDVR0jBBgwFoAUxK/XGfDMjjBoyso7cv9r16qiyY4wDwYDVR0TAQH/BAUwAwEB
/zAKBggqhkjOPQQDAgNJADBGAiEA4ly/LxOku0KgmsLX8iXCePrPHt3cuUYEoShb
Csn3ivoCIQC7fHOEEb+BgJUs9EE68+6ZswJe2Nnc7WfA5SXsapsKWQ==
-----END CERTIFICATE-----`;
const farCertificate = `-----BEGIN CERTIFICATE-----
MIIBcjCCARmgAwIBAgIUQqyD70jbixbKbg0HfODJLJdNVp8wCgYIKoZIzj0EAwIw
DjEMMAoGA1UEAwwDZmFyMCAXDTI2MTIwMjE1NTIwMloYDzIwNTQwNDE5MTU1MjAy
WjAOMQwwCgYDVQQDDANmYXIwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARMRqhG
qSU+dTxMJ759L7zFzizobMSp7BY2i+lBgGWO2egagWd2eHt5Ew8zzlnMqeSL+bFp
sS/NKbStsf8Avu9uo1MwUTAdBgNVHQ4EFgQUBgCVyNJ/vxtL/6zxzVy897Ozxscw
HwYDVR0jBBgwFoAUBgCVyNJ/vxtL/6zxzVy897OzxscwDwYDVR0TAQH/BAUwAwEB
/zAKBggqhkjOPQQDAgNHADBEAiAtWMB9vzNwL58P51jGHjd0RPiGSHS/sSNa0K7A
PveCNwIgBYF8dVkkjI+Dq9lfzR73dwZjuR+Qi7an07eVwQ7aZ5E=
-----END CERTIFICATE-----`;

const now = Date.parse("2026-12-02T12:00:00Z");

const object = (kind: string, name: string, fields: Record<string, unknown> = {}, namespace = "default") =>
  ({
    kind,
    metadata: { name, namespace, uid: `${kind}-${name}` },
    selfLink: `/x/${kind}/${name}`,
    ...fields,
  }) as unknown as KubeObject;

const found = (given: Partial<CheckInputs>) =>
  runChecks({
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
  }).map((finding) => `${finding.severity} ${finding.checkId} ${finding.name}: ${finding.message}`);

const tlsSecret = (name: string, pem: string) =>
  object("Secret", name, { type: "kubernetes.io/tls", data: { "tls.crt": btoa(pem), "tls.key": btoa("x") } });

describe("references to ConfigMaps and Secrets", () => {
  const pod = object("Pod", "api", {
    spec: {
      volumes: [
        { name: "settings", configMap: { name: "api-settings" } },
        { name: "maybe", configMap: { name: "optional-one", optional: true } },
        { name: "certs", secret: { secretName: "api-tls" } },
        { name: "both", projected: { sources: [{ configMap: { name: "shared" } }] } },
      ],
      containers: [
        {
          name: "api",
          env: [{ name: "TOKEN", valueFrom: { secretKeyRef: { name: "api-token", key: "t" } } }],
          envFrom: [{ configMapRef: { name: "api-settings" } }],
        },
      ],
    },
    status: { phase: "Running" },
  });

  it("finds each missing one once, and leaves out optional ones", () => {
    expect(
      found({
        pods: [pod],
        configMaps: [object("ConfigMap", "shared", {})],
        secrets: [object("Secret", "api-tls", {})],
      }),
    ).toEqual([
      "warning pod-missing-reference api: ConfigMap api-settings does not exist (volume settings)",
      "warning pod-missing-reference api: Secret api-token does not exist (container api)",
    ]);
  });

  it("says nothing of Secrets when they could not be listed", () => {
    const loaded = new Set<ListName>(["pods", "configMaps"]);

    expect(
      found({
        pods: [pod],
        configMaps: [object("ConfigMap", "shared", {}), object("ConfigMap", "api-settings", {})],
        loaded,
      }),
    ).toEqual([]);
  });

  it("ignores pods that have finished", () => {
    expect(
      found({ pods: [object("Pod", "done", { spec: (pod as any).spec, status: { phase: "Succeeded" } })] }),
    ).toEqual([]);
  });
});

describe("Services whose pods are not ready", () => {
  it("finds a Service whose selected pods are all unready", () => {
    const pod = (name: string, app: string, ready: string) =>
      ({
        kind: "Pod",
        selfLink: `/x/Pod/${name}`,
        metadata: { name, namespace: "default", uid: name, labels: { app } },
        status: { phase: "Running", conditions: [{ type: "Ready", status: ready }] },
      }) as unknown as KubeObject;
    const service = (name: string, app: string) => object("Service", name, { spec: { selector: { app } } });

    expect(
      found({
        pods: [
          pod("web-1", "web", "False"),
          pod("web-2", "web", "False"),
          pod("api-1", "api", "True"),
          pod("api-2", "api", "False"),
        ],
        services: [service("web", "web"), service("api", "api")],
      }),
    ).toEqual(["warning service-no-ready-pods web: 2 pods match app=web, none is ready"]);
  });
});

describe("TLS certificates", () => {
  it("reads when a certificate expires, in both time formats", () => {
    expect(certificateNotAfter(soonCertificate)?.toISOString()).toBe("2026-12-10T15:52:02.000Z");
    expect(certificateNotAfter(farCertificate)?.toISOString()).toBe("2054-04-19T15:52:02.000Z");
    expect(certificateNotAfter("no certificate")).toBeUndefined();
    expect(certificateNotAfter("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----")).toBeUndefined();
  });

  it("finds certificates expiring within two weeks, and expired ones as critical", () => {
    expect(found({ secrets: [tlsSecret("soon", soonCertificate), tlsSecret("far", farCertificate)] })).toEqual([
      "warning tls-certificate-expiry soon: Expires on 2026-12-10, in 8 days",
    ]);
    expect(found({ secrets: [tlsSecret("soon", soonCertificate)], now: Date.parse("2027-01-01T00:00:00Z") })).toEqual([
      "critical tls-certificate-expiry soon: Expired on 2026-12-10",
    ]);
  });
});

describe("workload hygiene", () => {
  it.each([
    ["nginx", true],
    ["nginx:latest", true],
    ["registry:5000/team/app", true],
    ["registry:5000/team/app:1.2", false],
    ["nginx@sha256:abc", false],
    ["nginx:1.27", false],
  ])("%s is unpinned: %s", (image, expected) => {
    expect(isUnpinnedImage(image)).toBe(expected);
  });

  it("finds unpinned images and missing resources of workloads", () => {
    const deployment = object("Deployment", "web", {
      spec: {
        template: {
          spec: {
            containers: [
              {
                name: "app",
                image: "web:latest",
                resources: { requests: { cpu: "100m", memory: "1Gi" }, limits: { memory: "1Gi" } },
              },
              { name: "sidecar", image: "proxy:2", resources: { requests: { cpu: "10m" } } },
            ],
          },
        },
      },
    });

    expect(found({ deployments: [deployment] })).toEqual([
      "info workload-unpinned-image web: app: web:latest",
      "info workload-no-resources web: sidecar has no memory request, memory limit",
    ]);
  });
});

describe("what charts often default to", () => {
  const withSpec = (spec: Record<string, unknown>, namespace = "default") =>
    ({
      ...object("DaemonSet", "agent", { spec: { template: { spec } } }, namespace),
    }) as KubeObject;
  const fine = { resources: { requests: { cpu: "1m", memory: "1Mi" }, limits: { memory: "1Mi" } }, image: "a:1" };

  it("finds privileged containers and host access, outside kube-system", () => {
    const risky = withSpec({
      hostNetwork: true,
      volumes: [{ name: "logs", hostPath: { path: "/var/log" } }],
      containers: [{ name: "agent", ...fine, securityContext: { privileged: true } }],
    });

    expect(found({ daemonSets: [risky] })).toEqual([
      "info workload-privileged agent: Privileged: agent",
      "info workload-host-access agent: hostNetwork, hostPath /var/log",
    ]);
  });

  it("leaves kube-system and unprivileged workloads alone", () => {
    const system = withSpec(
      { hostNetwork: true, containers: [{ name: "a", ...fine, securityContext: { privileged: true } }] },
      "kube-system",
    );
    const plain = withSpec({ containers: [{ name: "a", ...fine, securityContext: { privileged: false } }] });

    expect(found({ daemonSets: [system, plain] })).toEqual([]);
  });
});
