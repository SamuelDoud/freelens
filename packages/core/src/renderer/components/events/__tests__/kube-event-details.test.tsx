/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { JsonApiErrorParsed } from "@freelensapp/json-api";
import { kubeEventApiInjectable } from "@freelensapp/kube-api-specifics";
import { KubeEvent, Node, Pod } from "@freelensapp/kube-object";
import { act, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../cluster-frame-context/for-namespaced-resources.injectable";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import watchReconnectInjectable from "../../../k8s/watch-reconnect/watch-reconnect.injectable";
import subscribeStoresInjectable from "../../../kube-watch-api/subscribe-stores.injectable";
import storesAndApisCanBeCreatedInjectable from "../../../stores-apis-can-be-created.injectable";
import showDetailsInjectable from "../../kube-detail-params/show-details.injectable";
import { renderFor } from "../../test-utils/renderFor";
import getPodByIdInjectable from "../../workloads-pods/get-pod-by-id.injectable";
import { KubeEventDetails } from "../kube-event-details";
import eventStoreInjectable from "../store.injectable";

import type { KubeApiWatchOptions } from "@freelensapp/kube-api";
import type { KubeEventData } from "@freelensapp/kube-object";

import type { RenderResult } from "@testing-library/react";
import type { Mock } from "vitest";

import type { ShowDetails } from "../../kube-detail-params/show-details.injectable";
import type { DiRender } from "../../test-utils/renderFor";
import type { EventStore } from "../store";

const pod = new Pod({
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "some-pod",
    namespace: "default",
    resourceVersion: "1",
    uid: "some-pod-uid",
    selfLink: "/api/v1/namespaces/default/pods/some-pod",
  },
});

function createEvent(name: string, overrides: Partial<KubeEventData> = {}): KubeEvent {
  return new KubeEvent({
    apiVersion: "v1",
    kind: "Event",
    metadata: {
      name,
      namespace: "default",
      resourceVersion: "1",
      uid: `${name}-uid`,
      selfLink: `/api/v1/namespaces/default/events/${name}`,
    },
    involvedObject: {
      apiVersion: "v1",
      kind: "Pod",
      name: "some-pod",
      namespace: "default",
      resourceVersion: "1",
      uid: "some-pod-uid",
      fieldPath: "",
    },
    ...overrides,
  });
}

const longMessage = `Back-off pulling image "registry.example.com/some/image:latest": ${"x".repeat(300)}`;

const legacyWarning = createEvent("legacy-warning", {
  type: "Warning",
  reason: "BackOff",
  message: longMessage,
  count: 3,
  firstTimestamp: "2026-11-24T10:00:00Z",
  lastTimestamp: "2026-11-24T10:05:00Z",
  source: { component: "kubelet", host: "node-1" },
  involvedObject: {
    apiVersion: "v1",
    kind: "Pod",
    name: "some-pod",
    namespace: "default",
    resourceVersion: "1",
    uid: "some-pod-uid",
    fieldPath: "spec.containers{app}",
  },
});

const newOnce = createEvent("new-once", {
  type: "Normal",
  reason: "Scaled",
  message: "Scaled once",
  eventTime: "2026-11-24T10:10:00.123456Z",
  reportingComponent: "keda-operator",
});

const newRepeated = createEvent("new-repeated", {
  type: "Normal",
  reason: "Scaled",
  message: "Scaled again",
  eventTime: "2026-11-24T10:01:00.000000Z",
  series: { count: 4, lastObservedTime: "2026-11-24T10:20:00.000000Z" },
  reportingComponent: "keda-operator",
});

describe("<KubeEventDetails />", () => {
  let render: DiRender;
  let events: KubeEvent[];
  let showDetails: Mock<ShowDetails>;
  let list: Mock;
  let watch: Mock<(opts: KubeApiWatchOptions<KubeEvent, KubeEventData>) => void>;
  let subscribeStores: Mock;
  let unsubscribeStores: Mock;
  let scheduleReconnect: Mock;
  let result: RenderResult;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T11:00:00Z"));

    const di = getDiForUnitTesting();

    events = [];
    showDetails = vi.fn<ShowDetails>();
    list = vi.fn().mockImplementation(async () => events);
    watch = vi.fn();
    unsubscribeStores = vi.fn();
    subscribeStores = vi.fn().mockReturnValue(unsubscribeStores);
    scheduleReconnect = vi.fn().mockReturnValue(() => {});

    di.override(
      eventStoreInjectable,
      () =>
        ({
          getEventsByObject: () => events,
        }) as Partial<EventStore> as EventStore,
    );
    di.override(subscribeStoresInjectable, () => subscribeStores);
    di.override(watchReconnectInjectable, () => ({ schedule: scheduleReconnect }) as never);
    di.override(showDetailsInjectable, () => showDetails);
    di.override(kubeEventApiInjectable, () => ({ list, watch }) as never);

    render = renderFor(di);
  });

  const getRows = () => [...result.baseElement.querySelectorAll(".TableRow")] as HTMLElement[];
  const getCells = (row: HTMLElement) => [...row.querySelectorAll(".TableCell")] as HTMLElement[];

  describe("given an object without events", () => {
    beforeEach(() => {
      result = render(<KubeEventDetails object={pod} />);
    });

    it("shows that no events were found", () => {
      expect(result.getByText("No events found")).toBeInTheDocument();
    });

    it("shows no table", () => {
      expect(result.baseElement.querySelector(".Table")).toBeNull();
    });
  });

  describe("given an object with more events than a details table shows at once", () => {
    beforeEach(() => {
      events = Array.from({ length: 25 }, (_, index) =>
        createEvent(`event-${index}`, {
          message: `Event ${index}`,
          lastTimestamp: new Date(Date.parse("2026-11-24T10:00:00Z") + index * 60_000).toISOString(),
        }),
      );
      result = render(<KubeEventDetails object={pod} />);
    });

    it("shows them in a virtual table, newest first", () => {
      expect(result.baseElement.querySelector(".Table")).toHaveClass("virtual");
      expect(getRows()[0].dataset.testid).toBe("kube-event-details-row-event-24-uid");
    });
  });

  describe("given an object with legacy and events.k8s.io/v1 events", () => {
    beforeEach(() => {
      events = [legacyWarning, newOnce, newRepeated];
      result = render(<KubeEventDetails object={pod} />);
    });

    it("shows the columns Reason, Message, Source, Count and Last Seen", () => {
      const head = result.baseElement.querySelector(".TableHead") as HTMLElement;

      // A text title is the badge of its tooltip; the mock of the tooltip repeats it.
      expect(getCells(head).map((cell) => (cell.querySelector(".badge") ?? cell).textContent)).toEqual([
        "Reason",
        "Message",
        "Source",
        "Count",
        "Last Seen",
      ]);
    });

    it("shows one row per event, newest first", () => {
      expect(getRows().map((row) => row.dataset.testid)).toEqual([
        "kube-event-details-row-new-repeated-uid",
        "kube-event-details-row-new-once-uid",
        "kube-event-details-row-legacy-warning-uid",
      ]);
    });

    it("shows the reason, the message, the source, the count and the time since the event was last seen", () => {
      expect(
        ["new-repeated-uid", "new-once-uid", "legacy-warning-uid"].map((id) =>
          ["reason", "message", "source", "count", "last-seen"].map(
            (column) => result.getByTestId(`kube-event-details-${column}-${id}`).textContent,
          ),
        ),
      ).toEqual([
        ["Scaled", "Scaled again", "keda-operator", "4", "40m"],
        ["Scaled", "Scaled once", "keda-operator", "1", "49m"],
        ["BackOff", longMessage, "kubelet node-1", "3", "55m"],
      ]);
    });

    it("shows the reason of a Warning event in red, and its message as any other", () => {
      const [newest, , warning] = getRows();
      const [warningReason, warningMessage] = getCells(warning);
      const [newestReason, newestMessage] = getCells(newest);

      expect(warningReason.className).toMatch(/warning/);
      expect(warningMessage.className).not.toMatch(/warning/);
      expect(newestReason.className).not.toMatch(/warning/);
      expect(newestMessage.className).not.toMatch(/warning/);
    });

    it("shows the full reason in the tooltip of the reason", () => {
      expect(result.getByTestId("tooltip-content-for-kube-event-details-reason-legacy-warning-uid").textContent).toBe(
        "BackOff",
      );
    });

    it("shows the full message and the sub-object in the tooltip of the message", () => {
      const tooltip = result.getByTestId("tooltip-content-for-kube-event-details-message-legacy-warning-uid");

      expect(tooltip).toHaveTextContent(longMessage);
      expect(tooltip).toHaveTextContent("Sub-object: spec.containers{app}");
    });

    it("shows the message alone in the tooltip of an event without a sub-object", () => {
      expect(result.getByTestId("tooltip-content-for-kube-event-details-message-new-once-uid").textContent).toBe(
        "Scaled once",
      );
    });

    it("shows when the event was last seen in the tooltip of Last Seen", () => {
      expect(result.getByTestId("tooltip-content-for-kube-event-details-last-seen-new-repeated-uid").textContent).toBe(
        "2026-11-24T10:20:00Z",
      );
    });

    describe("when a row is clicked", () => {
      beforeEach(() => {
        const [, , warning] = getRows();

        fireEvent.click(warning);
      });

      it("opens the details of the event", () => {
        expect(showDetails).toHaveBeenCalledWith("/api/v1/namespaces/default/events/legacy-warning", false);
      });
    });
  });

  describe("following the object's own events", () => {
    const ownEvents = { fieldSelector: "involvedObject.uid=some-pod-uid" };
    const resourceVersionKey = "involvedObject/some-pod-uid";
    const podAt = (resourceVersion: string, uid = "some-pod-uid") =>
      new Pod({
        apiVersion: "v1",
        kind: "Pod",
        metadata: {
          name: "some-pod",
          namespace: "default",
          resourceVersion,
          uid,
          selfLink: "/api/v1/namespaces/default/pods/some-pod",
        },
      });
    const renderAndList = async (object: Pod | Node = pod) => {
      result = render(<KubeEventDetails object={object} />);
      await act(async () => {});
    };
    const receive = (type: "ADDED" | "MODIFIED" | "DELETED", event: KubeEvent) =>
      act(() => watch.mock.lastCall?.[0].callback?.({ type, object: event as unknown as KubeEventData }, null));
    const failWatch = () => act(() => watch.mock.lastCall?.[0].callback?.(null, new Response(null, { status: 410 })));

    it("does not load the events of the other objects", async () => {
      await renderAndList();

      expect(subscribeStores).not.toHaveBeenCalled();
    });

    it("lists the events of the object, and watches them from there", async () => {
      await renderAndList();

      expect(list).toHaveBeenCalledExactlyOnceWith(
        { namespace: "default", resourceVersionKey, reqInit: { signal: expect.any(AbortSignal) } },
        ownEvents,
      );
      expect(watch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ namespace: "default", resourceVersionKey, query: ownEvents }),
      );
    });

    it("lists and watches the events of a node by its kind and name, as their uid is not reliable", async () => {
      await renderAndList(
        new Node({
          apiVersion: "v1",
          kind: "Node",
          metadata: { name: "node-1", resourceVersion: "1", selfLink: "/api/v1/nodes/node-1", uid: "node-uid" },
        }),
      );

      const nodeEvents = { fieldSelector: "involvedObject.kind=Node,involvedObject.name=node-1" };

      expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ namespace: "" }), nodeEvents);
      expect(watch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ namespace: "", query: nodeEvents }));
    });

    it("shows the events that the store has until the object's own are listed", async () => {
      events = [createEvent("backoff", { count: 2 })];
      list.mockResolvedValue([createEvent("backoff", { count: 5 }), createEvent("oom")]);

      result = render(<KubeEventDetails object={pod} />);
      expect(getRows()).toHaveLength(1);

      await act(async () => {});
      expect(getRows()).toHaveLength(2);
      expect(result.getByTestId("kube-event-details-count-backoff-uid")).toHaveTextContent("5");
    });

    it("leaves out listed events about another object", async () => {
      list.mockResolvedValue([
        createEvent("other", {
          involvedObject: {
            apiVersion: "v1",
            kind: "Pod",
            name: "other-pod",
            namespace: "default",
            resourceVersion: "1",
            uid: "other-pod-uid",
            fieldPath: "",
          },
        }),
      ]);

      await renderAndList();

      expect(result.getByText("No events found")).toBeInTheDocument();
    });

    it("shows a new event, a repeat of it in the same row, and removes a deleted one", async () => {
      await renderAndList();

      receive("ADDED", createEvent("backoff", { count: 1 }));
      expect(result.getByTestId("kube-event-details-count-backoff-uid")).toHaveTextContent("1");

      receive("MODIFIED", createEvent("backoff", { count: 7 }));
      expect(getRows()).toHaveLength(1);
      expect(result.getByTestId("kube-event-details-count-backoff-uid")).toHaveTextContent("7");

      receive("DELETED", createEvent("backoff", { count: 7 }));
      expect(result.getByText("No events found")).toBeInTheDocument();
    });

    it("lists the events again when the watch fails, and shows the ones it had meanwhile", async () => {
      list.mockResolvedValueOnce([createEvent("backoff")]);
      await renderAndList();

      failWatch();
      expect(getRows()).toHaveLength(1);
      expect(scheduleReconnect).toHaveBeenLastCalledWith(expect.any(Function), 1);

      list.mockResolvedValueOnce([createEvent("backoff"), createEvent("oom")]);
      await act(async () => scheduleReconnect.mock.lastCall?.[0]());
      expect(getRows()).toHaveLength(2);
      expect(watch).toHaveBeenCalledTimes(2);

      failWatch();
      expect(scheduleReconnect).toHaveBeenLastCalledWith(expect.any(Function), 2);

      list.mockRejectedValueOnce(new Error("no answer"));
      await act(async () => scheduleReconnect.mock.lastCall?.[0]());
      expect(getRows()).toHaveLength(2);
      expect(scheduleReconnect).toHaveBeenLastCalledWith(expect.any(Function), 3);
    });

    it("lists the events again when the first list fails, and shows the store's meanwhile", async () => {
      events = [createEvent("backoff")];
      list.mockRejectedValueOnce(new JsonApiErrorParsed({ code: 500, message: "unreachable" }, ["unreachable"], 500));

      await renderAndList();
      expect(subscribeStores).not.toHaveBeenCalled();
      expect(getRows()).toHaveLength(1);
      expect(scheduleReconnect).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 1);

      list.mockResolvedValueOnce([createEvent("backoff"), createEvent("oom")]);
      await act(async () => scheduleReconnect.mock.lastCall?.[0]());
      expect(getRows()).toHaveLength(2);
      expect(watch).toHaveBeenCalledTimes(1);
    });

    it("subscribes to the store when the events may not be listed", async () => {
      events = [createEvent("backoff")];
      // What a GET answered 403 rejects with.
      list.mockRejectedValue({ kind: "Status", apiVersion: "v1", status: "Failure", reason: "Forbidden", code: 403 });

      await renderAndList();
      expect(subscribeStores).toHaveBeenCalledTimes(1);
      expect(scheduleReconnect).not.toHaveBeenCalled();
      expect(getRows()).toHaveLength(1);

      result.unmount();
      expect(unsubscribeStores).toHaveBeenCalledTimes(1);
    });

    it("does not list the events again when the object changes", async () => {
      await renderAndList(podAt("1"));

      result.rerender(<KubeEventDetails object={podAt("2")} />);
      await act(async () => vi.advanceTimersByTime(10_000));

      expect(list).toHaveBeenCalledTimes(1);
      expect(watch).toHaveBeenCalledTimes(1);
    });

    it("follows the events of another object instead", async () => {
      await renderAndList(podAt("1"));

      result.rerender(<KubeEventDetails object={podAt("1", "other-uid")} />);
      await act(async () => {});

      expect(watch).toHaveBeenCalledTimes(2);
      expect(watch.mock.calls[0][0].abortController?.signal.aborted).toBe(true);
      expect(watch.mock.calls[1][0].abortController?.signal.aborted).toBe(false);
    });

    it("stops the watch when the details are closed", async () => {
      await renderAndList();

      result.unmount();

      expect(watch.mock.lastCall?.[0].abortController?.signal.aborted).toBe(true);
    });

    it("starts no watch when the details are closed before the events are listed", async () => {
      result = render(<KubeEventDetails object={pod} />);
      result.unmount();
      await act(async () => {});

      expect(list.mock.lastCall?.[0].reqInit.signal.aborted).toBe(true);
      expect(watch).not.toHaveBeenCalled();
    });
  });
});

describe("<KubeEventDetails /> of a node, for a user who may list the events of only one of the selected namespaces", () => {
  it("shows the events of that namespace, and watches them", async () => {
    const di = getDiForUnitTesting();
    const list = vi.fn(async ({ namespace }: { namespace?: string }) => {
      if (namespace !== "default") {
        throw { kind: "Status", apiVersion: "v1", status: "Failure", reason: "Forbidden", code: 403 };
      }

      return [
        createEvent("not-ready", {
          involvedObject: {
            apiVersion: "v1",
            kind: "Node",
            name: "node-1",
            namespace: "",
            resourceVersion: "",
            uid: "node-1",
            fieldPath: "",
          },
        }),
      ];
    });
    const watch = vi.fn();

    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.unoverride(subscribeStoresInjectable);
    di.override(getPodByIdInjectable, () => () => undefined);
    di.override(clusterFrameContextForNamespacedResourcesInjectable, () => ({
      allNamespaces: ["default", "refused", "not-selected"],
      contextNamespaces: ["default", "refused"],
      hasSelectedAll: false,
      isLoadingAll: () => false,
      isGlobalWatchEnabled: () => false,
      isGlobalListEnabled: () => false,
    }));
    di.override(
      kubeEventApiInjectable,
      () =>
        ({
          apiBase: "/api/v1/events",
          isNamespaced: true,
          kind: "Event",
          getResourceVersion: (namespace: string) => (namespace === "default" ? "1" : undefined),
          list,
          watch,
        }) as never,
    );

    const result = renderFor(di)(
      <KubeEventDetails
        object={
          new Node({
            apiVersion: "v1",
            kind: "Node",
            metadata: { name: "node-1", resourceVersion: "1", selfLink: "/api/v1/nodes/node-1", uid: "node-uid" },
          })
        }
      />,
    );

    await vi.waitFor(() => expect(result.getByTestId("kube-event-details-row-not-ready-uid")).toBeInTheDocument());
    expect(list.mock.calls.map(([{ namespace }]) => namespace)).toEqual(["", "default", "refused"]);
    expect(watch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ namespace: "default" }));
  });
});
