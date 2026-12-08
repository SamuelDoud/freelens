/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { act, fireEvent, waitFor } from "@testing-library/react";
import { observable } from "mobx";
import navigateToEntitySettingsInjectable from "../../../common/front-end-routing/routes/entity-settings/navigate-to-entity-settings.injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import openAiChatInjectable from "../../ai-chat/renderer/open-ai-chat.injectable";
import { getClusterCloudStatusChannel } from "../../cloud/common/state";
import { controlPlanePauseChannel, controlPlaneViewChannel } from "../common/channels";
import navigateToControlPlaneInjectable from "../common/navigate-to-control-plane.injectable";
import { controlPlanePageOf } from "../common/pages";
import { askAiMessage, askAiMessageOf, ControlPlanePage } from "./control-plane-page";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";
import { ControlPlaneStrip } from "./control-plane-strip";

import type { ClusterCloudStatus } from "../../cloud/common/state";
import type { ControlPlaneStatus, ControlPlaneView } from "../common/summary";

const barChart = vi.fn();

vi.mock("../../../renderer/components/chart", () => ({
  BarChart: (props: { name: string }) => {
    barChart(props);

    return <div data-testid={`bar-chart-${props.name}`} />;
  },
}));

const now = Date.now();
const notInMetrics = "Not among the metrics of /metrics.";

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
    notPublished: [
      "scheduler.pendingPods",
      "scheduler.attemptRate",
      "scheduler.attemptLatencyP99",
      "kcm.workqueueDepth",
      "kcm.workqueueLatencyP99",
      "kcm.workqueueAddRate",
      "kcm.nodeEvictionRate",
      "storage.dbInUseBytes",
      "storage.dbUsagePercent",
      "etcd.hasLeader",
      "etcd.leaderChanges",
      "resources.apiserverCpuPercent",
      "resources.apiserverMemoryPercent",
      "resources.etcdCpuPercent",
      "resources.etcdMemoryPercent",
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
    { id: "storage.dbSizeBytes", source: "apiserver", latest: 2e8, total: [[now, 2e8]] },
    { id: "storage.objects", unavailable: { reason: "not-exposed", message: notInMetrics } },
    { id: "storage.requestLatencyP99", unavailable: { reason: "not-exposed", message: notInMetrics } },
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

const noCredentials: ClusterCloudStatus = {
  clusterId: "c1",
  state: "unavailable",
  cloud: "aws",
  provider: "eks",
  message:
    "No AWS credentials are tied to this cluster: its kubeconfig signs in without `aws eks get-token`. Pick an AWS profile in Cluster Settings → Cloud.",
  unavailable: {
    reason: "no-credentials",
    message:
      "No AWS credentials are tied to this cluster: its kubeconfig signs in without `aws eks get-token`. Pick an AWS profile in Cluster Settings → Cloud.",
  },
};

describe("<ControlPlanePage/>", () => {
  let request: ReturnType<typeof vi.fn>;
  let send: ReturnType<typeof vi.fn>;
  let openAiChat: ReturnType<typeof vi.fn>;
  let navigate: ReturnType<typeof vi.fn>;
  let navigateToSettings: ReturnType<typeof vi.fn>;
  let cloudStatus: ClusterCloudStatus;
  let render: ReturnType<typeof renderFor>;

  const answer = (shown: ControlPlaneView) =>
    request.mockImplementation(async (channel: { id: string }) =>
      channel.id === controlPlaneViewChannel.id
        ? shown
        : channel.id === getClusterCloudStatusChannel.id
          ? cloudStatus
          : undefined,
    );

  beforeEach(() => {
    const di = getDiForUnitTesting();

    request = vi.fn();
    cloudStatus = { clusterId: "c1", state: "none", message: "No cloud provider detected." };
    answer(view);
    send = vi.fn();
    openAiChat = vi.fn(async () => {});
    navigate = vi.fn();
    navigateToSettings = vi.fn();
    di.override(requestFromChannelInjectionToken, () => request as never);
    di.override(sendMessageToChannelInjectionToken, () => send as never);
    di.override(hostedClusterIdInjectable, () => "c1");
    di.override(openAiChatInjectable, () => openAiChat as never);
    di.override(navigateToControlPlaneInjectable, () => navigate as never);
    di.override(navigateToEntitySettingsInjectable, () => navigateToSettings as never);
    render = renderFor(di);
    barChart.mockReset();
    setVisibility("visible");
  });

  afterEach(() => {
    setVisibility("visible");
  });

  it("shows the provider, the tiles, the health checks and one line per part on the overview", async () => {
    const result = render(<ControlPlanePage page="overview" />);

    await waitFor(() => expect(result.getByTestId("control-plane-tiles")).toBeInTheDocument());

    expect(request).toHaveBeenCalledWith(controlPlaneViewChannel, { clusterId: "c1", range: "live" });
    expect(result.getByTestId("control-plane-badge")).toHaveTextContent("K8s");
    expect(result.getByTestId("control-plane-tile-apiserver.latencyP99")).toHaveTextContent("84 ms");
    expect(result.getByTestId("control-plane-checks-health.readyz")).toHaveTextContent("all 2 passing");
    expect(result.getByTestId("control-plane-page-line-apiserver")).toHaveTextContent(
      "API serverLatency p99 84 ms · Requests 52 req/s",
    );
    expect(result.getByTestId("control-plane-page-line-storage")).toHaveTextContent("2 without data");
    expect(result.queryByTestId("control-plane-chart-apiserver.requestRate-verb")).not.toBeInTheDocument();

    fireEvent.click(result.getByTestId("control-plane-tile-apiserver.latencyP99"));
    expect(navigate).toHaveBeenCalledWith("apiserver");

    fireEvent.click(result.getByText("Storage", { selector: "button" }));
    expect(navigate).toHaveBeenCalledWith("storage");
  });

  it("leaves out what the platform does not publish: its lines, its tiles and a part with nothing left", async () => {
    const result = render(<ControlPlanePage page="overview" />);

    await waitFor(() => expect(result.getByTestId("control-plane-page-lines")).toBeInTheDocument());

    expect(result.queryByTestId("control-plane-page-line-controller-manager")).not.toBeInTheDocument();
    expect(result.getByTestId("control-plane-page-line-scheduler")).toBeInTheDocument();
    expect(result.queryByText(/etcd/)).not.toBeInTheDocument();
    expect(result.queryByTestId("control-plane-section-resources")).not.toBeInTheDocument();
    result.unmount();

    answer({
      ...view,
      provider: { ...view.provider, notPublished: [...view.provider.notPublished, "apf.rejectedRate"] },
    });

    const again = render(<ControlPlanePage page="overview" />);

    await waitFor(() => expect(again.getByTestId("control-plane-tile-apiserver.latencyP99")).toBeInTheDocument());
    expect(again.queryByTestId("control-plane-tile-apf.rejectedRate")).not.toBeInTheDocument();
  });

  it("shows a part's charts on its own page, one per dimension", async () => {
    const result = render(<ControlPlanePage page="apiserver" />);

    await waitFor(() => expect(result.getByTestId("control-plane-section-apiserver")).toBeInTheDocument());

    expect(result.getByRole("heading", { level: 2 })).toHaveTextContent("API server");
    expect(result.getByTestId("control-plane-chart-apiserver.requestRate-verb")).toHaveTextContent(
      "one API server of 3",
    );
    expect(result.getByTestId("bar-chart-Requests by verb")).toBeInTheDocument();
    expect(result.queryByTestId("control-plane-tiles")).not.toBeInTheDocument();
    expect(result.queryByTestId("control-plane-section-scheduler")).not.toBeInTheDocument();
  });

  it("lists the webhook configurations on the webhooks page", async () => {
    const result = render(<ControlPlanePage page="webhooks" />);

    expect(await waitFor(() => result.getByTestId("control-plane-webhooks"))).toHaveTextContent("validate.kyverno.svc");
    expect(result.getByText("2 more")).toBeInTheDocument();
  });

  it("collapses the unavailable metrics of a part into one line per reason, with the fix", async () => {
    const result = render(<ControlPlanePage page="storage" />);
    const section = await waitFor(() => result.getByTestId("control-plane-section-storage"));
    const notExposedLines = section.querySelectorAll('[data-testid="control-plane-unavailable-not-exposed"]');

    expect(notExposedLines).toHaveLength(1);
    expect(notExposedLines[0]).toHaveTextContent(`Not exposed: Stored objects, Storage latency p99 — ${notInMetrics}`);
    expect(notExposedLines[0]).toHaveTextContent("Kubernetes metrics reference");
    expect(section).not.toHaveTextContent("etcd");
    expect(section).not.toHaveTextContent("Database usage");
    result.unmount();

    const scheduler = render(<ControlPlanePage page="scheduler" />);
    const forbidden = await waitFor(() => scheduler.getByTestId("control-plane-unavailable-forbidden"));

    expect(forbidden).toHaveTextContent("Not allowed: Unscheduled pods");
    expect(forbidden.querySelector("pre")).toHaveTextContent("freelens-control-plane-viewer");
    expect(scheduler.getByTestId("control-plane-section-scheduler")).not.toHaveTextContent("Pending pods");
  });

  it("says so on a part the platform publishes nothing of", async () => {
    const result = render(<ControlPlanePage page="controller-manager" />);

    expect(await waitFor(() => result.getByTestId("control-plane-not-published"))).toHaveTextContent(
      "Kubernetes does not publish the metrics of its controller manager.",
    );
  });

  it("says a reason that several parts share once on the overview, and in full on a part's page", async () => {
    const expired = {
      reason: "credentials-expired" as const,
      message: "The SSO session of the AWS profile work has expired.",
      fix: { kind: "command" as const, text: "aws sso login --profile work" },
    };
    const ranged: ControlPlaneView = {
      ...view,
      range: "1h",
      status: "unknown",
      metrics: [
        { id: "health.readyz", unavailable: expired },
        { id: "apiserver.requestRate", unavailable: expired },
        { id: "apf.executingSeats", unavailable: expired },
        { id: "scheduler.unscheduledPods", unavailable: expired },
      ],
    };

    answer(ranged);

    const result = render(<ControlPlanePage page="overview" />);
    const shared = await waitFor(() => result.getByTestId("control-plane-shared-credentials-expired"));

    expect(shared).toHaveTextContent(expired.message);
    expect(shared.querySelector("pre")).toHaveTextContent("aws sso login --profile work");
    expect(result.getAllByText(expired.message, { exact: false })).toHaveLength(1);
    expect(result.getByTestId("control-plane-section-health")).toHaveTextContent("Readiness checks — see above.");
    expect(result.getAllByTestId("control-plane-dot")[0]).toHaveAttribute("data-status", "unknown");
    result.unmount();

    const scheduler = render(<ControlPlanePage page="scheduler" />);

    expect(
      await waitFor(() => scheduler.getByTestId("control-plane-unavailable-credentials-expired")),
    ).toHaveTextContent(`Unscheduled pods — ${expired.message}`);
  });

  it("says on the overview that no cloud credentials are tied, and links to Cluster Settings → Cloud", async () => {
    cloudStatus = noCredentials;

    const result = render(<ControlPlanePage page="overview" />);
    const line = await waitFor(() => result.getByTestId("control-plane-cloud"));

    expect(line).toHaveTextContent("No cloud credentials: No AWS credentials are tied to this cluster");
    expect(line).toHaveTextContent("Pick an AWS profile in Cluster Settings → Cloud.");

    fireEvent.click(result.getByTestId("control-plane-cloud-settings-link"));
    expect(navigateToSettings).toHaveBeenCalledWith("c1", "cloud");
  });

  it("does not repeat the cloud line when the history of a range lacks the same credentials", async () => {
    cloudStatus = noCredentials;
    answer({
      ...view,
      range: "1h",
      metrics: [
        { id: "apiserver.requestRate", unavailable: noCredentials.unavailable! },
        { id: "scheduler.unscheduledPods", unavailable: noCredentials.unavailable! },
      ],
    });

    const result = render(<ControlPlanePage page="overview" />);

    await waitFor(() => expect(result.getByTestId("control-plane-cloud")).toBeInTheDocument());
    expect(result.getAllByText(/No AWS credentials are tied to this cluster/)).toHaveLength(1);
    expect(result.queryByTestId("control-plane-shared-no-credentials")).not.toBeInTheDocument();
  });

  it("names the tied credentials on the overview", async () => {
    cloudStatus = {
      clusterId: "c1",
      state: "verified",
      cloud: "aws",
      provider: "eks",
      tiedBy: "aws-vault exec work -- aws eks get-token, profile work",
      message: "The cloud's cluster has the kubeconfig's endpoint.",
    };

    const result = render(<ControlPlanePage page="overview" />);

    expect(await waitFor(() => result.getByTestId("control-plane-cloud"))).toHaveTextContent(
      "AWS credentials: aws-vault exec work -- aws eks get-token, profile work · identity verified",
    );
  });

  it("enables only Live without a history source, and says why", async () => {
    const result = render(<ControlPlanePage page="overview" />);

    await waitFor(() => expect(result.getByTestId("control-plane-range-live")).toBeInTheDocument());

    expect(result.getByTestId("control-plane-range-live")).toBeEnabled();
    expect(result.getByTestId("control-plane-range-1h")).toBeDisabled();
    expect(result.getByTestId("control-plane-range-1h")).toHaveAttribute("title", view.history.message);
    expect(result.getByTestId("control-plane-history-note")).toHaveTextContent(view.history.message!);
  });

  it("shows a source's reason and fix when its chip is clicked", async () => {
    const result = render(<ControlPlanePage page="scheduler" />);

    fireEvent.click(await waitFor(() => result.getByTestId("control-plane-source-objects")));

    expect(result.getByTestId("control-plane-source-detail-objects")).toHaveTextContent("Not allowed.");
    expect(result.getByTestId("control-plane-source-detail-objects").querySelector("pre")).toBeInTheDocument();
  });

  it("pauses sampling when the page is hidden, and asks again when it is visible", async () => {
    const result = render(<ControlPlanePage page="overview" />);

    await waitFor(() => expect(result.getByTestId("control-plane-tiles")).toBeInTheDocument());

    const asked = request.mock.calls.length;

    act(() => setVisibility("hidden"));
    expect(send).toHaveBeenCalledWith(controlPlanePauseChannel, { clusterId: "c1" });

    act(() => setVisibility("visible"));
    await waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(asked));
  });

  it("opens a chat that starts from the health tool, for the part the page shows", async () => {
    const result = render(<ControlPlanePage page="overview" />);

    fireEvent.click(await waitFor(() => result.getByTestId("control-plane-ask-ai")));
    expect(openAiChat).toHaveBeenCalledWith(undefined, askAiMessage);
    result.unmount();

    const scheduler = render(<ControlPlanePage page="scheduler" />);

    fireEvent.click(await waitFor(() => scheduler.getByTestId("control-plane-ask-ai")));
    expect(openAiChat).toHaveBeenLastCalledWith(undefined, askAiMessageOf(controlPlanePageOf("scheduler")));
    expect(askAiMessageOf(controlPlanePageOf("scheduler"))).toContain('component "scheduler"');
  });
});

describe("<ControlPlaneStrip/>", () => {
  const status = (latest?: ControlPlaneStatus["latest"]): ControlPlaneStatus => ({
    provider: { id: "eks", name: "Amazon EKS", badge: "EKS", preview: true, notPublished: [] },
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

  it("says the health, names the provider on hover, and opens the page's overview", () => {
    const { result, navigate } = renderStrip(status());
    const fact = result.getByTestId("cluster-info-control-plane");
    const strip = result.getByTestId("control-plane-strip");

    expect(fact).toHaveTextContent("Control plane");
    expect(strip).toHaveTextContent(/^healthy$/);
    expect(fact.querySelector("dd")).toHaveAttribute("title", "healthy (Amazon EKS)");

    fireEvent.click(result.getByText("healthy"));
    expect(navigate).toHaveBeenCalledWith(undefined);
  });

  it("adds the numbers the page sampled, which open the API server's page", () => {
    const { result, navigate } = renderStrip(status({ at: Date.now(), latencyP99: 0.12, errorRatio: 0.0002 }));

    expect(result.getByTestId("control-plane-strip")).toHaveTextContent("healthy · p99 120 ms · 0.02% errors");

    fireEvent.click(result.getByTestId("control-plane-strip-apiserver"));
    expect(navigate).toHaveBeenCalledWith("apiserver");
  });

  it("shows nothing before the probe answered", () => {
    const { result } = renderStrip(undefined);

    expect(result.queryByTestId("control-plane-strip")).not.toBeInTheDocument();
  });
});
