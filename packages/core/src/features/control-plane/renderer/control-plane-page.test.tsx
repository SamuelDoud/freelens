/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { act, fireEvent, waitFor } from "@testing-library/react";
import { observable } from "mobx";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import { controlPlanePauseChannel, controlPlaneViewChannel } from "../common/channels";
import navigateToControlPlaneInjectable from "../common/navigate-to-control-plane.injectable";
import { askAiMessage, ControlPlanePage } from "./control-plane-page";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";
import { ControlPlaneStrip } from "./control-plane-strip";

import type { ControlPlaneStatus, ControlPlaneView } from "../common/summary";

const barChart = vi.fn();

vi.mock("../../../renderer/components/chart", () => ({
  BarChart: (props: { name: string }) => {
    barChart(props);

    return <div data-testid={`bar-chart-${props.name}`} />;
  },
}));

const now = Date.now();
const notExposed = "The scheduler serves its metrics on port 10259 of its own host.";

const view: ControlPlaneView = {
  clusterId: "c1",
  provider: {
    id: "generic",
    name: "Kubernetes",
    badge: "K8s",
    confidence: 0,
    signals: [],
    docs: [
      { title: "Kubernetes metrics reference", url: "https://kubernetes.io/docs/reference/instrumentation/metrics/" },
    ],
  },
  range: "live",
  status: "healthy",
  sources: [
    { id: "apiserver", kind: "k8s-prometheus", role: "live", state: "available", lastSampleAt: now, durationMs: 120 },
    {
      id: "objects",
      kind: "k8s-objects",
      role: "live",
      state: "unavailable",
      unavailable: {
        reason: "forbidden",
        message: "The API server refused GET /api/v1/pods: your user may not read it.",
        fix: { kind: "rbac-yaml", text: "kind: ClusterRole\nname: freelens-control-plane-viewer" },
      },
    },
    { id: "apf-dump", kind: "k8s-prometheus", role: "live", state: "idle" },
  ],
  metrics: [
    {
      id: "health.readyz",
      source: "health",
      latest: 1,
      checks: [
        { name: "ping", ok: true },
        { name: "etcd", ok: true },
      ],
    },
    {
      id: "apiserver.requestRate",
      source: "apiserver",
      latest: 52,
      total: [
        [now - 15_000, 50],
        [now, 52],
      ],
      byDimension: [
        {
          dimension: "verb",
          hidden: 0,
          series: [
            { label: "GET", latest: 40, points: [[now, 40]] },
            { label: "LIST", latest: 12, points: [[now, 12]] },
          ],
        },
      ],
      replicaNote: "one API server of 3",
    },
    { id: "apiserver.latencyP99", source: "apiserver", latest: 0.084, total: [[now, 0.084]] },
    {
      id: "scheduler.unscheduledPods",
      unavailable: {
        reason: "forbidden",
        message: "The API server refused GET /api/v1/pods: your user may not read it.",
        fix: { kind: "rbac-yaml", text: "kind: ClusterRole\nname: freelens-control-plane-viewer" },
      },
    },
    { id: "scheduler.pendingPods", unavailable: { reason: "not-exposed", message: notExposed } },
    { id: "scheduler.attemptRate", unavailable: { reason: "not-exposed", message: notExposed } },
    { id: "scheduler.attemptLatencyP99", unavailable: { reason: "not-exposed", message: notExposed } },
  ],
  history: { available: false, message: "Ranges beyond Live need a history source." },
  replicas: { seen: 1, leases: 3 },
  sampledSince: now - 60_000,
  intervalSeconds: 15,
  webhooks: [
    {
      configuration: "kyverno-resource",
      name: "validate.kyverno.svc",
      type: "validating",
      failurePolicy: "Fail",
      timeoutSeconds: 10,
    },
  ],
  webhooksHidden: 2,
};

const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("<ControlPlanePage/>", () => {
  let request: ReturnType<typeof vi.fn>;
  let send: ReturnType<typeof vi.fn>;
  let openAiChat: ReturnType<typeof vi.fn>;
  let render: ReturnType<typeof renderFor>;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    request = vi.fn(async (channel: { id: string }) => (channel.id === controlPlaneViewChannel.id ? view : undefined));
    send = vi.fn();
    openAiChat = vi.fn(async () => {});
    di.override(requestFromChannelInjectionToken, () => request as never);
    di.override(sendMessageToChannelInjectionToken, () => send as never);
    di.override(hostedClusterIdInjectable, () => "c1");
    di.override(openAiChatInjectable, () => openAiChat as never);
    render = renderFor(di);
    barChart.mockReset();
    setVisibility("visible");
  });

  afterEach(() => {
    setVisibility("visible");
  });

  it("shows the provider, the tiles and one chart per dimension", async () => {
    const result = render(<ControlPlanePage />);

    await waitFor(() => expect(result.getByTestId("control-plane-tiles")).toBeInTheDocument());

    expect(request).toHaveBeenCalledWith(controlPlaneViewChannel, { clusterId: "c1", range: "live" });
    expect(result.getByTestId("control-plane-badge")).toHaveTextContent("K8s");
    expect(result.getByTestId("control-plane-tile-apiserver.latencyP99")).toHaveTextContent("84 ms");
    expect(result.getByTestId("control-plane-chart-apiserver.requestRate-verb")).toHaveTextContent(
      "one API server of 3",
    );
    expect(result.getByTestId("bar-chart-Requests by verb")).toBeInTheDocument();
    expect(result.getByTestId("control-plane-checks-health.readyz")).toHaveTextContent("all 2 passing");
    expect(result.getByTestId("control-plane-webhooks")).toHaveTextContent("validate.kyverno.svc");
    expect(result.getByText("2 more")).toBeInTheDocument();
  });

  it("collapses the unavailable metrics of a section into one line per reason, with the fix", async () => {
    const result = render(<ControlPlanePage />);
    const section = await waitFor(() => result.getByTestId("control-plane-section-scheduler"));

    const notExposedLines = section.querySelectorAll('[data-testid="control-plane-unavailable-not-exposed"]');

    expect(notExposedLines).toHaveLength(1);
    expect(notExposedLines[0]).toHaveTextContent(
      `Not exposed: Pending pods, Scheduling attempts, Attempt latency p99 — ${notExposed}`,
    );
    expect(notExposedLines[0]).toHaveTextContent("Kubernetes metrics reference");

    const forbidden = section.querySelector('[data-testid="control-plane-unavailable-forbidden"]');

    expect(forbidden).toHaveTextContent("Not allowed: Unscheduled pods");
    expect(forbidden?.querySelector("pre")).toHaveTextContent("freelens-control-plane-viewer");
  });

  it("says a reason that several sections share once, at the top with its fix, and the sections point to it", async () => {
    const noCredentials = {
      reason: "credentials-expired" as const,
      message: "The SSO session of the AWS profile work has expired.",
      fix: { kind: "command" as const, text: "aws sso login --profile work" },
    };
    const ranged: ControlPlaneView = {
      ...view,
      range: "1h",
      status: "unknown",
      metrics: [
        { id: "apiserver.requestRate", unavailable: noCredentials },
        { id: "apf.executingSeats", unavailable: noCredentials },
        { id: "scheduler.pendingPods", unavailable: noCredentials },
      ],
    };

    request.mockImplementation(async (channel: { id: string }) =>
      channel.id === controlPlaneViewChannel.id ? ranged : undefined,
    );

    const result = render(<ControlPlanePage />);
    const shared = await waitFor(() => result.getByTestId("control-plane-shared-credentials-expired"));

    expect(shared).toHaveTextContent(noCredentials.message);
    expect(shared.querySelector("pre")).toHaveTextContent("aws sso login --profile work");
    expect(result.getAllByText(noCredentials.message, { exact: false })).toHaveLength(1);
    expect(result.getByTestId("control-plane-section-scheduler")).toHaveTextContent("Pending pods — see above.");
    expect(result.getByTestId("control-plane-dot")).toHaveAttribute("data-status", "unknown");
    expect(result.getByText("no data")).toBeInTheDocument();
  });

  it("enables only Live without a history source, and says why", async () => {
    const result = render(<ControlPlanePage />);

    await waitFor(() => expect(result.getByTestId("control-plane-range-live")).toBeInTheDocument());

    expect(result.getByTestId("control-plane-range-live")).toBeEnabled();
    expect(result.getByTestId("control-plane-range-1h")).toBeDisabled();
    expect(result.getByTestId("control-plane-range-1h")).toHaveAttribute("title", view.history.message);
    expect(result.getByTestId("control-plane-history-note")).toHaveTextContent(view.history.message!);
  });

  it("shows a source's reason and fix when its chip is clicked", async () => {
    const result = render(<ControlPlanePage />);

    fireEvent.click(await waitFor(() => result.getByTestId("control-plane-source-objects")));

    expect(result.getByTestId("control-plane-source-detail-objects")).toHaveTextContent("Not allowed.");
    expect(result.getByTestId("control-plane-source-detail-objects").querySelector("pre")).toBeInTheDocument();
  });

  it("pauses sampling when the page is hidden, and asks again when it is visible", async () => {
    const result = render(<ControlPlanePage />);

    await waitFor(() => expect(result.getByTestId("control-plane-tiles")).toBeInTheDocument());

    const asked = request.mock.calls.length;

    act(() => setVisibility("hidden"));
    expect(send).toHaveBeenCalledWith(controlPlanePauseChannel, { clusterId: "c1" });

    act(() => setVisibility("visible"));
    await waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(asked));
  });

  it("opens a chat that starts from the health tool", async () => {
    const result = render(<ControlPlanePage />);

    fireEvent.click(await waitFor(() => result.getByTestId("control-plane-ask-ai")));

    expect(openAiChat).toHaveBeenCalledWith(undefined, askAiMessage);
  });
});

describe("<ControlPlaneStrip/>", () => {
  const status = (latest?: ControlPlaneStatus["latest"]): ControlPlaneStatus => ({
    provider: { id: "eks", name: "Amazon EKS", badge: "EKS", preview: true },
    status: "healthy",
    readyz: { ok: true, statusCode: 200, checkedAt: Date.now() },
    ...(latest ? { latest } : {}),
  });

  const renderStrip = (value: ControlPlaneStatus | undefined) => {
    const di = getDiForUnitTesting();
    const navigate = vi.fn();

    di.override(controlPlaneStatusInjectable, () => observable.box(value));
    di.override(navigateToControlPlaneInjectable, () => navigate);

    return { result: renderFor(di)(<ControlPlaneStrip />), navigate };
  };

  it("says the health, names the provider on hover, and opens the page", () => {
    const { result, navigate } = renderStrip(status());
    const fact = result.getByTestId("cluster-info-control-plane");
    const strip = result.getByTestId("control-plane-strip");

    expect(fact).toHaveTextContent("Control plane");
    expect(strip).toHaveTextContent(/^healthy$/);
    expect(fact.querySelector("dd")).toHaveAttribute("title", "healthy (Amazon EKS)");

    fireEvent.click(strip);
    expect(navigate).toHaveBeenCalled();
  });

  it("adds the numbers the page sampled", () => {
    const { result } = renderStrip(status({ at: Date.now(), latencyP99: 0.12, errorRatio: 0.0002 }));

    expect(result.getByTestId("control-plane-strip")).toHaveTextContent("p99 120 ms · 0.02% errors");
  });

  it("shows nothing before the probe answered", () => {
    const { result } = renderStrip(undefined);

    expect(result.queryByTestId("control-plane-strip")).not.toBeInTheDocument();
  });
});
