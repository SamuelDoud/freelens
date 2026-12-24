/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import asyncFn from "@async-fn/vitest";
import { Deployment, Pod } from "@freelensapp/kube-object";
import { flushPromises } from "@freelensapp/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeploymentApi, NamespaceApi, PodApi } from "./endpoints";
import { KubeJsonApi } from "./kube-json-api";
import { createMockResponseFromStream, createMockResponseFromString, MockResponseStream } from "./mock-responses";

import type { Fetch as JsonApiFetch } from "@freelensapp/json-api";
import type { KubeJsonApiData, KubeJsonApiDataFor } from "@freelensapp/kube-object";
import type { Logger } from "@freelensapp/logger";

import type { AsyncFnMock } from "@async-fn/vitest";
import type { MockedFunction } from "vitest";

import type { KubeApiWatchCallback } from "./kube-api";
import type { IKubeWatchEvent } from "./kube-watch-event";

describe("KubeApi", () => {
  let fetchMock: AsyncFnMock<JsonApiFetch>;
  let logger: Logger;
  let kubeJsonApi: KubeJsonApi;

  beforeEach(() => {
    fetchMock = asyncFn();

    logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      silly: vi.fn(),
      warn: vi.fn(),
    };

    kubeJsonApi = new KubeJsonApi(
      {
        fetch: fetchMock,
        logger,
      },
      {
        apiBase: "/api-kube",
        serverAddress: "http://127.0.0.1:9999",
      },
      {
        headers: {
          "content-type": "application/json",
        },
      },
    );
  });

  describe("pod logs", () => {
    it.each([false, true])("fetches logs with an optional abort signal (provided: %s)", async (withSignal) => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const controller = new AbortController();
      const signal = withSignal ? controller.signal : undefined;
      const logs = api.getLogs({ name: "test", namespace: "default" }, { container: "app" }, signal);
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/test/log?container=app";
      expect(fetchMock.mock.lastCall?.[0]).toBe(url);
      expect(fetchMock.mock.lastCall?.[1]?.signal).toBe(signal);

      await fetchMock.resolve(createMockResponseFromString(url, "log line"));
      expect(await logs).toBe("log line");
    });

    it("returns a log line that looks like JSON as text, by the text/plain the API server sends logs with", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const logs = api.getLogs({ name: "test", namespace: "default" }, { container: "app" });
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/test/log?container=app";
      const line = '{"level":"info","msg":"started"}\n';

      await fetchMock.resolve(createMockResponseFromString(url, line, 200, { "content-type": "text/plain" }));
      expect(await logs).toBe(line);
    });

    it("leaves undefined and null query values out of the URL", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const logs = api.getLogs(
        { name: "test", namespace: "default" },
        { container: "app", tailLines: 1000, timestamps: undefined, previous: null as never },
      );
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/test/log?container=app&tailLines=1000";
      expect(fetchMock.mock.lastCall?.[0]).toBe(url);

      await fetchMock.resolve(createMockResponseFromString(url, "log line"));
      expect(await logs).toBe("log line");
    });
  });

  describe("query parameters", () => {
    it("keeps false and zero values", async () => {
      const request = kubeJsonApi.getResponse("/api/v1/pods", {
        query: { watch: false, limit: 0, labelSelector: undefined },
      });
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/pods?watch=false&limit=0";
      expect(fetchMock.mock.lastCall?.[0]).toBe(url);

      await fetchMock.resolve(createMockResponseFromString(url, "{}"));
      await request;
    });

    it("adds no query string when every value is undefined", async () => {
      const request = kubeJsonApi.get("/api/v1/pods", { query: { watch: undefined } });
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/pods";
      expect(fetchMock.mock.lastCall?.[0]).toBe(url);

      await fetchMock.resolve(createMockResponseFromString(url, "{}"));
      await request;
    });

    it("adds no question mark to a listing URL when every value is undefined", () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });

      expect(api.getUrl({ namespace: "default" }, { resourceVersion: undefined })).toBe(
        "/api/v1/namespaces/default/pods",
      );
    });
  });

  describe("listing pods with pagination", () => {
    let api: PodApi;

    const podData = (name: string) => ({
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name,
        namespace: "default",
        uid: name,
        resourceVersion: "10",
        selfLink: `/api/v1/namespaces/default/pods/${name}`,
      },
    });

    const listPage = (names: string[], metadata: Record<string, unknown> = {}) =>
      JSON.stringify({
        apiVersion: "v1",
        kind: "PodList",
        metadata: { resourceVersion: "10", ...metadata },
        items: names.map(podData),
      });

    beforeEach(() => {
      api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
    });

    it("follows continue tokens and reports each page as it arrives", async () => {
      const onPage = vi.fn();
      const listing = api.list({ pageSize: 2, onPage });
      await flushPromises();

      const firstUrl = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2";
      expect(fetchMock.mock.lastCall?.[0]).toBe(firstUrl);

      await fetchMock.resolve(
        createMockResponseFromString(
          firstUrl,
          listPage(["pod-1", "pod-2"], { continue: "next-page", remainingItemCount: 1 }),
        ),
      );
      await flushPromises();

      const secondUrl = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2&continue=next-page";
      expect(fetchMock.mock.lastCall?.[0]).toBe(secondUrl);
      expect(onPage).toHaveBeenCalledTimes(1);
      expect(onPage.mock.lastCall?.[0]).toMatchObject({ loaded: 2, remainingItemCount: 1, resourceVersion: "10" });
      expect(onPage.mock.lastCall?.[0].items.map((pod: Pod) => pod.getName())).toEqual(["pod-1", "pod-2"]);

      await fetchMock.resolve(createMockResponseFromString(secondUrl, listPage(["pod-3"])));

      const pods = (await listing) as Pod[];
      expect(pods.map((pod) => pod.getName())).toEqual(["pod-1", "pod-2", "pod-3"]);
      expect(onPage).toHaveBeenCalledTimes(2);
      expect(onPage.mock.lastCall?.[0]).toMatchObject({ loaded: 3 });
    });

    it("rejects instead of resolving to the pages so far when a later page has an empty body", async () => {
      const listing = api.list({ pageSize: 2 });
      const rejection = expect(listing).rejects.toThrow(
        "GET multiple request to /api/v1/pods returned a page without a list of items",
      );
      await flushPromises();

      await fetchMock.resolve(
        createMockResponseFromString(
          "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2",
          listPage(["pod-1", "pod-2"], { continue: "next-page" }),
        ),
      );
      await flushPromises();
      await fetchMock.resolve(
        createMockResponseFromString("http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2&continue=next-page", ""),
      );
      await rejection;
    });

    it("says which page is the last", async () => {
      const onPage = vi.fn();
      const listing = api.list({ pageSize: 2, onPage });
      await flushPromises();

      await fetchMock.resolve(
        createMockResponseFromString(
          "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2",
          listPage(["pod-1", "pod-2"], { continue: "next-page" }),
        ),
      );
      await flushPromises();
      expect(onPage.mock.lastCall?.[0]).toMatchObject({ done: false });

      await fetchMock.resolve(
        createMockResponseFromString(
          "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2&continue=next-page",
          listPage(["pod-3"]),
        ),
      );
      await listing;
      expect(onPage.mock.lastCall?.[0]).toMatchObject({ done: true });
    });

    it("doubles the pages up to maxPageSize", async () => {
      const listing = api.list({ pageSize: 2, maxPageSize: 6 });
      const limits: string[] = [];

      for (const [index, token] of ["a", "b", "c", ""].entries()) {
        await flushPromises();

        const url = fetchMock.mock.lastCall?.[0] as string;

        limits.push(new URL(url).searchParams.get("limit") ?? "");
        await fetchMock.resolve(
          createMockResponseFromString(url, listPage([`pod-${index}`], token ? { continue: token } : {})),
        );
      }

      await listing;
      expect(limits).toEqual(["2", "4", "6", "6"]);
    });

    it("does not paginate when the caller sets an explicit limit", async () => {
      const listing = api.list({ pageSize: 2 }, { limit: 1 });
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=1";
      expect(fetchMock.mock.lastCall?.[0]).toBe(url);

      await fetchMock.resolve(createMockResponseFromString(url, listPage(["pod-1"], { continue: "next-page" })));

      const pods = (await listing) as Pod[];
      expect(pods.map((pod) => pod.getName())).toEqual(["pod-1"]);
      expect(fetchMock.mock.calls).toHaveLength(1);
    });

    it("restarts from the first page when a continue token has expired", async () => {
      const listing = api.list({ pageSize: 2 });
      await flushPromises();

      const firstUrl = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2";
      await fetchMock.resolve(
        createMockResponseFromString(firstUrl, listPage(["pod-1", "pod-2"], { continue: "stale-token" })),
      );
      await flushPromises();

      const expiredUrl = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2&continue=stale-token";
      expect(fetchMock.mock.lastCall?.[0]).toBe(expiredUrl);

      const expired = JSON.stringify({
        apiVersion: "v1",
        kind: "Status",
        code: 410,
        reason: "Expired",
        message: "The provided continue parameter is too old",
      });
      await fetchMock.resolve(createMockResponseFromString(expiredUrl, expired, 410));
      await flushPromises();

      // Restarted without a continue token, discarding the first snapshot.
      expect(fetchMock.mock.lastCall?.[0]).toBe(firstUrl);

      await fetchMock.resolve(
        createMockResponseFromString(firstUrl, listPage(["pod-1", "pod-2"], { continue: "fresh-token" })),
      );
      await flushPromises();

      const freshUrl = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2&continue=fresh-token";
      await fetchMock.resolve(createMockResponseFromString(freshUrl, listPage(["pod-3"])));

      const pods = (await listing) as Pod[];
      expect(pods.map((pod) => pod.getName())).toEqual(["pod-1", "pod-2", "pod-3"]);
    });

    it("stops fetching pages when the request is aborted", async () => {
      const controller = new AbortController();
      const listing = api.list({ pageSize: 2, reqInit: { signal: controller.signal } });
      await flushPromises();

      const firstUrl = "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=2";

      controller.abort();

      // Attach the rejection expectation before the page resolves, so the
      // rejection is never momentarily unhandled.
      const expectation = expect(listing).rejects.toMatchObject({ name: "AbortError" });

      await fetchMock.resolve(
        createMockResponseFromString(firstUrl, listPage(["pod-1", "pod-2"], { continue: "next-page" })),
      );

      await expectation;
      expect(fetchMock.mock.calls).toHaveLength(1);
    });
  });

  describe("managed field sets", () => {
    let api: PodApi;

    const managedFields = () => [
      {
        manager: "kubectl",
        operation: "Apply",
        apiVersion: "v1",
        time: "2026-11-13T00:00:00Z",
        fieldsType: "FieldsV1",
        fieldsV1: { "f:spec": { "f:containers": {} } },
      },
      {
        manager: "kubelet",
        operation: "Update",
        apiVersion: "v1",
        subresource: "status",
        fieldsType: "FieldsV1",
        fieldsV1: { "f:status": {} },
      },
    ];

    const podData = (name: string) => ({
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name,
        namespace: "default",
        uid: name,
        resourceVersion: "10",
        managedFields: managedFields(),
      },
    });

    const withoutFieldSets = () => managedFields().map(({ fieldsV1: _fieldSet, ...rest }) => rest);

    beforeEach(() => {
      api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
    });

    it("leaves them out of listed objects and keeps the rest of each entry", async () => {
      const listing = api.list();
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/pods";
      await fetchMock.resolve(
        createMockResponseFromString(
          url,
          JSON.stringify({
            apiVersion: "v1",
            kind: "PodList",
            metadata: { resourceVersion: "10" },
            items: [podData("pod-1")],
          }),
        ),
      );

      const [pod] = (await listing) as Pod[];
      expect(pod.metadata.managedFields).toEqual(withoutFieldSets());
    });

    it("keeps them on an object read on its own", async () => {
      const getting = api.get({ name: "pod-1", namespace: "default" });
      await flushPromises();

      const url = "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/pod-1";
      await fetchMock.resolve(createMockResponseFromString(url, JSON.stringify(podData("pod-1"))));

      const pod = (await getting) as Pod;
      expect(pod.metadata.managedFields).toEqual(managedFields());
    });

    it("leaves them out of watched objects", async () => {
      const stream = new MockResponseStream();
      const callback = vi.fn();
      const stopWatch = api.watch({ namespace: "default", callback });
      await flushPromises();

      const url =
        "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600";
      await fetchMock.resolve(createMockResponseFromStream(url, stream));
      stream.push(`${JSON.stringify({ type: "MODIFIED", object: podData("pod-1") })}\n`);
      await flushPromises();

      expect(callback.mock.lastCall?.[0].object.metadata.managedFields).toEqual(withoutFieldSets());

      stopWatch();
      stream.end();
      stream.destroy();
    });
  });

  describe("watching with bookmarks", () => {
    it("advances the version of the watched namespace and leaves the callback out", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const stream = new MockResponseStream();
      const callback = vi.fn();
      const onBookmark = vi.fn();
      const stopWatch = api.watch({ namespace: "default", callback, onBookmark });
      await flushPromises();

      await fetchMock.resolve(
        createMockResponseFromStream(
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600",
          stream,
        ),
      );
      stream.push(
        `${JSON.stringify({ type: "BOOKMARK", object: { kind: "Pod", metadata: { resourceVersion: "42" } } })}\n`,
      );
      await flushPromises();

      expect(callback).not.toHaveBeenCalled();
      expect(onBookmark).toHaveBeenCalledWith("42");
      expect(api.getResourceVersion("default")).toBe("42");

      stopWatch();
      stream.end();
      stream.destroy();
    });

    it("advances only the version of its key for a watch with a key of its own", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const stream = new MockResponseStream();

      api.setResourceVersion("default", "7");

      const stopWatch = api.watch({ namespace: "default", resourceVersionKey: "object/default/a" });
      await flushPromises();

      await fetchMock.resolve(
        createMockResponseFromStream(
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600",
          stream,
        ),
      );
      stream.push(
        `${JSON.stringify({ type: "BOOKMARK", object: { kind: "Pod", metadata: { resourceVersion: "42" } } })}\n`,
      );
      await flushPromises();

      expect(api.getResourceVersion("object/default/a")).toBe("42");
      expect(api.getResourceVersion("default")).toBe("7");

      stopWatch();
      stream.end();
      stream.destroy();
    });
  });

  describe("restarting a watch from the version its caller holds", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("asks the caller again at every restart rather than reading the version the API remembers", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const stream = new MockResponseStream();
      let held = "10";
      const stopWatch = api.watch({ namespace: "default", getResourceVersion: () => held });
      await flushPromises();

      const first =
        "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?watch=1&resourceVersion=10&allowWatchBookmarks=true&timeoutSeconds=600";

      expect(fetchMock.mock.lastCall?.[0]).toBe(first);

      await fetchMock.resolve(createMockResponseFromStream(first, stream));

      // Another list of the same API moves the remembered version on, past
      // events (a delete among them) this watch's caller has not seen.
      api.setResourceVersion("default", "20");
      api.setResourceVersion("", "20");
      held = "15";

      vi.useFakeTimers();
      stream.end();
      stream.destroy();
      await vi.advanceTimersByTimeAsync(1500);

      expect(fetchMock.mock.lastCall?.[0]).toBe(first.replace("resourceVersion=10", "resourceVersion=15"));

      stopWatch();
    });

    it("lets an explicit query version win", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const stopWatch = api.watch({
        namespace: "default",
        query: { resourceVersion: "7" },
        getResourceVersion: () => "10",
      });
      await flushPromises();

      expect(fetchMock.mock.lastCall?.[0]).toContain("resourceVersion=7&");

      stopWatch();
    });
  });

  describe("watching with a query", () => {
    it("narrows the watch with it", async () => {
      const api = new PodApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
      const stopWatch = api.watch({ namespace: "default", query: { fieldSelector: "status.phase!=Succeeded" } });
      await flushPromises();

      expect(fetchMock.mock.lastCall?.[0]).toBe(
        "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?watch=1&allowWatchBookmarks=true&fieldSelector=status.phase!%3DSucceeded&timeoutSeconds=600",
      );

      stopWatch();
    });
  });

  describe("patching deployments", () => {
    let api: DeploymentApi;

    beforeEach(() => {
      api = new DeploymentApi({
        logDebug: vi.fn(),
        logError: vi.fn(),
        logInfo: vi.fn(),
        logWarn: vi.fn(),
        maybeKubeApi: kubeJsonApi,
      });
    });

    describe("when patching a resource without providing a strategy", () => {
      let patchRequest: Promise<Deployment | null>;

      beforeEach(async () => {
        patchRequest = api.patch(
          { name: "test", namespace: "default" },
          {
            spec: { replicas: 2 },
          },
        );

        // This is needed because of how JS promises work
        await flushPromises();
      });

      it("requests a patch using strategic merge", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test",
          {
            headers: {
              "content-type": "application/strategic-merge-patch+json",
            },
            method: "PATCH",
            body: JSON.stringify({ spec: { replicas: 2 } }),
          },
        ]);
      });

      describe("when the patch request resolves with data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test",
              JSON.stringify({
                apiVersion: "v1",
                kind: "Deployment",
                metadata: {
                  name: "test",
                  namespace: "default",
                  resourceVersion: "1",
                  uid: "12345",
                },
                spec: {
                  replicas: 2,
                },
              }),
            ),
          );
        });

        it("resolves the patch call", async () => {
          expect(await patchRequest).toBeInstanceOf(Deployment);
        });
      });
    });

    describe("when patching a resource using json patch", () => {
      let patchRequest: Promise<Deployment | null>;

      beforeEach(async () => {
        patchRequest = api.patch(
          { name: "test", namespace: "default" },
          [{ op: "replace", path: "/spec/replicas", value: 2 }],
          "json",
        );

        // This is needed because of how JS promises work
        await flushPromises();
      });

      it("requests a patch using json merge", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test",
          {
            headers: {
              "content-type": "application/json-patch+json",
            },
            method: "PATCH",
            body: JSON.stringify([{ op: "replace", path: "/spec/replicas", value: 2 }]),
          },
        ]);
      });

      describe("when the patch request resolves with data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test",
              JSON.stringify({
                apiVersion: "v1",
                kind: "Deployment",
                metadata: {
                  name: "test",
                  namespace: "default",
                  resourceVersion: "1",
                  uid: "12345",
                },
                spec: {
                  replicas: 2,
                },
              }),
            ),
          );
        });

        it("resolves the patch call", async () => {
          expect(await patchRequest).toBeInstanceOf(Deployment);
        });
      });
    });

    describe("when patching a resource using merge patch", () => {
      let patchRequest: Promise<Deployment | null>;

      beforeEach(async () => {
        patchRequest = api.patch(
          { name: "test", namespace: "default" },
          { metadata: { annotations: { provisioned: "True" } } },
          "merge",
        );

        // This is needed because of how JS promises work
        await flushPromises();
      });

      it("requests a patch using json merge", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test",
          {
            headers: {
              "content-type": "application/merge-patch+json",
            },
            method: "PATCH",
            body: JSON.stringify({ metadata: { annotations: { provisioned: "True" } } }),
          },
        ]);
      });

      describe("when the patch request resolves with data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/apis/apps/v1/namespaces/default/deployments/test",
              JSON.stringify({
                apiVersion: "v1",
                kind: "Deployment",
                metadata: {
                  name: "test",
                  namespace: "default",
                  resourceVersion: "1",
                  uid: "12345",
                  annotations: {
                    provisioned: "True",
                  },
                },
              }),
            ),
          );
        });

        it("resolves the patch call", async () => {
          expect(await patchRequest).toBeInstanceOf(Deployment);
        });
      });
    });
  });

  describe("deleting pods (namespace scoped resource)", () => {
    let api: PodApi;

    beforeEach(() => {
      api = new PodApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
    });

    describe("when deleting by just name", () => {
      let deleteRequest: Promise<KubeJsonApiData>;

      beforeEach(async () => {
        deleteRequest = api.delete({ name: "foo" });

        // This is required for how JS promises work
        await flushPromises();
      });

      it("requests deleting pod in default namespace", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo?propagationPolicy=Background",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "DELETE",
          },
        ]);
      });

      describe("when request resolves", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo?propagationPolicy=Background"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo?propagationPolicy=Background",
              "{}",
            ),
          );
        });

        it("resolves the call", async () => {
          expect(await deleteRequest).toBeDefined();
        });
      });
    });

    describe("when deleting by name and empty namespace", () => {
      let deleteRequest: Promise<KubeJsonApiData>;

      beforeEach(async () => {
        deleteRequest = api.delete({ name: "foo", namespace: "" });

        // This is required for how JS promises work
        await flushPromises();
      });

      it("requests deleting pod in default namespace", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo?propagationPolicy=Background",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "DELETE",
          },
        ]);
      });

      describe("when request resolves", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo?propagationPolicy=Background"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo?propagationPolicy=Background",
              "{}",
            ),
          );
        });

        it("resolves the call", async () => {
          expect(await deleteRequest).toBeDefined();
        });
      });
    });

    describe("when deleting by name and namespace", () => {
      let deleteRequest: Promise<KubeJsonApiData>;

      beforeEach(async () => {
        deleteRequest = api.delete({ name: "foo", namespace: "test" });

        // This is required for how JS promises work
        await flushPromises();
      });

      it("requests deleting pod in given namespace", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/test/pods/foo?propagationPolicy=Background",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "DELETE",
          },
        ]);
      });

      describe("when request resolves", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/test/pods/foo?propagationPolicy=Background"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/test/pods/foo?propagationPolicy=Background",
              "{}",
            ),
          );
        });

        it("resolves the call", async () => {
          expect(await deleteRequest).toBeDefined();
        });
      });
    });

    describe("when deleting with finalizers", () => {
      const podUrl = "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foo";
      let deleteRequest: Promise<KubeJsonApiData>;

      beforeEach(async () => {
        deleteRequest = api.deleteWithFinalizers({ name: "foo", namespace: "default" });

        // This is required for how JS promises work
        await flushPromises();
      });

      it("clears the finalizers with a JSON merge patch", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          podUrl,
          {
            headers: {
              "content-type": "application/merge-patch+json",
            },
            method: "PATCH",
            body: JSON.stringify({ metadata: { finalizers: [] } }),
          },
        ]);
      });

      describe("when the patch request resolves", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            [podUrl],
            createMockResponseFromString(
              podUrl,
              JSON.stringify({
                apiVersion: "v1",
                kind: "Pod",
                metadata: {
                  name: "foo",
                  namespace: "default",
                  resourceVersion: "1",
                  uid: "12345",
                  finalizers: [],
                },
              }),
            ),
          );
        });

        it("force deletes the pod", () => {
          expect(fetchMock.mock.lastCall).toMatchObject([
            `${podUrl}?propagationPolicy=Background`,
            {
              method: "DELETE",
              body: JSON.stringify({
                kind: "DeleteOptions",
                apiVersion: "v1",
                gracePeriodSeconds: 0,
                propagationPolicy: "Background",
              }),
            },
          ]);
        });

        it("resolves the call", async () => {
          await fetchMock.resolveSpecific(
            [`${podUrl}?propagationPolicy=Background`],
            createMockResponseFromString(`${podUrl}?propagationPolicy=Background`, "{}"),
          );

          expect(await deleteRequest).toBeDefined();
        });
      });
    });
  });

  describe("deleting namespaces (cluster scoped resource)", () => {
    let api: NamespaceApi;

    beforeEach(() => {
      api = new NamespaceApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
    });

    describe("when deleting by just name", () => {
      let deleteRequest: Promise<KubeJsonApiData>;

      beforeEach(async () => {
        deleteRequest = api.delete({ name: "foo" });

        // This is required for how JS promises work
        await flushPromises();
      });

      it("requests deleting Namespace without namespace", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/foo?propagationPolicy=Background",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "DELETE",
          },
        ]);
      });

      describe("when request resolves", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/foo?propagationPolicy=Background"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/foo?propagationPolicy=Background",
              "{}",
            ),
          );
        });

        it("resolves the call", async () => {
          expect(await deleteRequest).toBeDefined();
        });
      });
    });

    describe("when deleting by name and empty namespace", () => {
      let deleteRequest: Promise<KubeJsonApiData>;

      beforeEach(async () => {
        deleteRequest = api.delete({ name: "foo", namespace: "" });

        // This is required for how JS promises work
        await flushPromises();
      });

      it("requests deleting Namespace without namespace", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/foo?propagationPolicy=Background",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "DELETE",
          },
        ]);
      });

      describe("when request resolves", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/foo?propagationPolicy=Background"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/foo?propagationPolicy=Background",
              "{}",
            ),
          );
        });

        it("resolves the call", async () => {
          expect(await deleteRequest).toBeDefined();
        });
      });
    });
  });

  describe("watching pods", () => {
    let api: PodApi;
    let stream: MockResponseStream;

    beforeEach(() => {
      api = new PodApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
      stream = new MockResponseStream();
    });

    afterEach(() => {
      stream.end();
      stream.destroy();
    });

    describe("when watching in a namespace", () => {
      let stopWatch: () => void;
      let callback: MockedFunction<KubeApiWatchCallback>;

      beforeEach(async () => {
        callback = vi.fn();
        stopWatch = api.watch({
          namespace: "kube-system",
          callback,
        });

        await flushPromises();
      });

      afterEach(async () => {
        stopWatch();
      });

      it("requests the watch", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "GET",
          },
        ]);
      });

      it("requests the watch with the query it is given", async () => {
        const stopFilteredWatch = api.watch({
          namespace: "kube-system",
          query: { fieldSelector: "metadata.name=foobar" },
        });

        await flushPromises();

        expect(fetchMock.mock.lastCall?.[0]).toBe(
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&fieldSelector=metadata.name%3Dfoobar&timeoutSeconds=600",
        );

        stopFilteredWatch();
      });

      it("requests the watch from the resourceVersion of the key it is given", async () => {
        api.setResourceVersion("some-object-key", "42");

        const stopKeyedWatch = api.watch({
          namespace: "kube-system",
          resourceVersionKey: "some-object-key",
        });

        await flushPromises();

        expect(fetchMock.mock.lastCall?.[0]).toBe(
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&resourceVersion=42&allowWatchBookmarks=true&timeoutSeconds=600",
        );

        stopKeyedWatch();
      });

      it("keeps the resourceVersion of an event of a keyed watch under the key only", () => {
        api.setResourceVersion("kube-system", "1");

        api["modifyWatchEvent"](
          {
            type: "MODIFIED",
            object: {
              apiVersion: "v1",
              kind: "Pod",
              metadata: {
                name: "foobar",
                namespace: "kube-system",
                resourceVersion: "2",
                uid: "123456",
                selfLink: "/api/v1/namespaces/kube-system/pods/foobar",
              },
            },
          },
          "some-object-key",
        );

        expect(api.getResourceVersion("some-object-key")).toBe("2");
        expect(api.getResourceVersion("kube-system")).toBe("1");
        expect(api.getResourceVersion("")).toBeUndefined();
      });

      describe("when the request resolves with a stream", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ([url, init]) => {
              const isMatch =
                url ===
                "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600";

              if (isMatch) {
                init?.signal?.addEventListener("abort", () => {
                  stream.destroy();
                });
              }

              return isMatch;
            },
            createMockResponseFromStream(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600",
              stream,
            ),
          );
        });

        describe("when some data comes back on the stream", () => {
          beforeEach(async () => {
            stream.push(
              `${JSON.stringify({
                type: "ADDED",
                object: {
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name: "foobar",
                    namespace: "kube-system",
                    resourceVersion: "1",
                    uid: "123456",
                  },
                },
              } as IKubeWatchEvent<KubeJsonApiDataFor<Pod>>)}\n`,
            );

            // The body is a `ReadableStream`, so the watch reads it a chunk at
            // a time off the microtask queue rather than on a sync `data` event.
            await flushPromises();
          });

          it("calls the callback with the data", () => {
            expect(callback).toBeCalledWith(
              {
                type: "ADDED",
                object: {
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name: "foobar",
                    namespace: "kube-system",
                    resourceVersion: "1",
                    selfLink: "/api/v1/namespaces/kube-system/pods/foobar",
                    uid: "123456",
                  },
                },
              },
              null,
            );
          });

          describe("when stopping the watch", () => {
            beforeEach(() => {
              stopWatch();
            });

            it("closes the stream", () => {
              expect(stream.destroyed).toBe(true);
            });
          });
        });
      });
    });

    describe("when watching in a namespace with an abort controller provided", () => {
      let callback: MockedFunction<KubeApiWatchCallback>;
      let abortController: AbortController;

      beforeEach(async () => {
        callback = vi.fn();
        abortController = new AbortController();
        api.watch({
          namespace: "kube-system",
          callback,
          abortController,
        });

        await flushPromises();
      });

      it("requests the watch", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "GET",
          },
        ]);
      });

      describe("when the request resolves with a stream", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ([url, init]) => {
              const isMatch =
                url ===
                "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600";

              if (isMatch) {
                init?.signal?.addEventListener("abort", () => {
                  stream.destroy();
                });
              }

              return isMatch;
            },
            createMockResponseFromStream(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=600",
              stream,
            ),
          );
        });

        describe("when some data comes back on the stream", () => {
          beforeEach(async () => {
            stream.push(
              `${JSON.stringify({
                type: "ADDED",
                object: {
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name: "foobar",
                    namespace: "kube-system",
                    resourceVersion: "1",
                    uid: "123456",
                  },
                },
              } as IKubeWatchEvent<KubeJsonApiDataFor<Pod>>)}\n`,
            );

            // The body is a `ReadableStream`, so the watch reads it a chunk at
            // a time off the microtask queue rather than on a sync `data` event.
            await flushPromises();
          });

          it("calls the callback with the data", () => {
            expect(callback).toBeCalledWith(
              {
                type: "ADDED",
                object: {
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name: "foobar",
                    namespace: "kube-system",
                    resourceVersion: "1",
                    selfLink: "/api/v1/namespaces/kube-system/pods/foobar",
                    uid: "123456",
                  },
                },
              },
              null,
            );
          });

          describe("when stopping the watch via the controller", () => {
            beforeEach(() => {
              abortController.abort();
            });

            it("closes the stream", () => {
              expect(stream.destroyed).toBe(true);
            });
          });
        });
      });
    });

    describe("when watching in a namespace with a timeout", () => {
      let stopWatch: () => void;
      let callback: MockedFunction<KubeApiWatchCallback>;

      beforeEach(async () => {
        callback = vi.fn();
        stopWatch = api.watch({
          namespace: "kube-system",
          callback,
          timeout: 60,
        });

        await flushPromises();
      });

      it("requests the watch", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=60",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "GET",
          },
        ]);
      });

      describe("when the request resolves with a stream", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ([url, init]) => {
              const isMatch =
                url ===
                "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=60";

              if (isMatch) {
                init?.signal?.addEventListener("abort", () => {
                  stream.destroy();
                });
              }

              return isMatch;
            },
            createMockResponseFromStream(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=60",
              stream,
            ),
          );
        });

        describe("when some data comes back on the stream", () => {
          beforeEach(async () => {
            stream.push(
              `${JSON.stringify({
                type: "ADDED",
                object: {
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name: "foobar",
                    namespace: "kube-system",
                    resourceVersion: "1",
                    uid: "123456",
                  },
                },
              } as IKubeWatchEvent<KubeJsonApiDataFor<Pod>>)}\n`,
            );

            // The body is a `ReadableStream`, so the watch reads it a chunk at
            // a time off the microtask queue rather than on a sync `data` event.
            await flushPromises();
          });

          it("calls the callback with the data", () => {
            expect(callback).toBeCalledWith(
              {
                type: "ADDED",
                object: {
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name: "foobar",
                    namespace: "kube-system",
                    resourceVersion: "1",
                    selfLink: "/api/v1/namespaces/kube-system/pods/foobar",
                    uid: "123456",
                  },
                },
              },
              null,
            );
          });

          describe("when stopping the watch", () => {
            beforeEach(() => {
              stopWatch();
            });

            it("closes the stream", () => {
              expect(stream.destroyed).toBe(true);
            });
          });

          describe("when the watch ends", () => {
            beforeEach(() => {
              stream.end();
            });

            it("requests a new watch", () => {
              expect(fetchMock.mock.lastCall).toMatchObject([
                "http://127.0.0.1:9999/api-kube/api/v1/namespaces/kube-system/pods?watch=1&allowWatchBookmarks=true&timeoutSeconds=60",
                {
                  headers: {
                    "content-type": "application/json",
                  },
                  method: "GET",
                },
              ]);
            });

            describe("when stopping the watch", () => {
              beforeEach(() => {
                stopWatch();
              });

              it("closes the stream", () => {
                expect(stream.destroyed).toBe(true);
              });
            });
          });
        });
      });
    });
  });

  describe("creating pods", () => {
    let api: PodApi;

    beforeEach(() => {
      api = new PodApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
    });

    describe("when creating a pod", () => {
      let createRequest: Promise<Pod | null>;

      beforeEach(async () => {
        createRequest = api.create(
          {
            name: "foobar",
            namespace: "default",
          },
          {
            metadata: {
              labels: {
                foo: "bar",
              },
            },
            spec: {
              containers: [
                {
                  name: "web",
                  image: "nginx",
                  ports: [
                    {
                      name: "web",
                      containerPort: 80,
                      protocol: "TCP",
                    },
                  ],
                },
              ],
            },
          },
        );

        // This is required because of how JS promises work
        await flushPromises();
      });

      it("should request to create a pod with full descriptor", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "POST",
            body: JSON.stringify({
              metadata: {
                labels: {
                  foo: "bar",
                },
                name: "foobar",
                namespace: "default",
              },
              spec: {
                containers: [
                  {
                    name: "web",
                    image: "nginx",
                    ports: [
                      {
                        name: "web",
                        containerPort: 80,
                        protocol: "TCP",
                      },
                    ],
                  },
                ],
              },
              kind: "Pod",
              apiVersion: "v1",
            }),
          },
        ]);
      });

      describe("when request resolves with data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods",
              JSON.stringify({
                kind: "Pod",
                apiVersion: "v1",
                metadata: {
                  name: "foobar",
                  namespace: "default",
                  labels: {
                    foo: "bar",
                  },
                  resourceVersion: "1",
                  uid: "123456798",
                },
                spec: {
                  containers: [
                    {
                      name: "web",
                      image: "nginx",
                      ports: [
                        {
                          name: "web",
                          containerPort: 80,
                          protocol: "TCP",
                        },
                      ],
                    },
                  ],
                },
              }),
            ),
          );
        });

        it("call should resolve in a Pod instance", async () => {
          expect(await createRequest).toBeInstanceOf(Pod);
        });
      });
    });
  });

  describe("updating pods", () => {
    let api: PodApi;

    beforeEach(() => {
      api = new PodApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
    });

    describe("when updating a pod", () => {
      let updateRequest: Promise<Pod | null>;

      beforeEach(async () => {
        updateRequest = api.update(
          {
            name: "foobar",
            namespace: "default",
          },
          {
            kind: "Pod",
            apiVersion: "v1",
            metadata: {
              labels: {
                foo: "bar",
              },
            },
            spec: {
              containers: [
                {
                  name: "web",
                  image: "nginx",
                  ports: [
                    {
                      name: "web",
                      containerPort: 80,
                      protocol: "TCP",
                    },
                  ],
                },
              ],
            },
          },
        );

        await flushPromises();
      });

      it("should request that the pod is updated", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foobar",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "PUT",
            body: JSON.stringify({
              kind: "Pod",
              apiVersion: "v1",
              metadata: {
                labels: {
                  foo: "bar",
                },
                name: "foobar",
                namespace: "default",
              },
              spec: {
                containers: [
                  {
                    name: "web",
                    image: "nginx",
                    ports: [
                      {
                        name: "web",
                        containerPort: 80,
                        protocol: "TCP",
                      },
                    ],
                  },
                ],
              },
            }),
          },
        ]);
      });

      describe("when the request resolves with data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foobar"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods/foobar",
              JSON.stringify({
                kind: "Pod",
                apiVersion: "v1",
                metadata: {
                  name: "foobar",
                  namespace: "default",
                  labels: {
                    foo: "bar",
                  },
                  resourceVersion: "1",
                  uid: "123456798",
                },
                spec: {
                  containers: [
                    {
                      name: "web",
                      image: "nginx",
                      ports: [
                        {
                          name: "web",
                          containerPort: 80,
                          protocol: "TCP",
                        },
                      ],
                    },
                  ],
                },
              }),
            ),
          );
        });

        it("the call should resolve to a Pod", async () => {
          expect(await updateRequest).toBeInstanceOf(Pod);
        });
      });
    });
  });

  describe("listing pods", () => {
    let api: PodApi;

    beforeEach(() => {
      api = new PodApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
    });

    describe("when listing pods with no descriptor", () => {
      let listRequest: Promise<Pod[] | null>;

      beforeEach(async () => {
        listRequest = api.list();

        await flushPromises();
      });

      it("should request that the pods from all namespaces", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "GET",
          },
        ]);
      });

      describe("when the request resolves with an empty PodList", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500",
              JSON.stringify({
                kind: "PodList",
                apiVersion: "v1",
                metadata: {},
                items: [],
              }),
            ),
          );
        });

        it("the call should resolve to an empty list", async () => {
          expect(await listRequest).toEqual([]);
        });
      });

      it("rejects when the request resolves with an items list that is not a Kubernetes list", async () => {
        const rejection = expect(listRequest).rejects.toThrow(
          "GET multiple request to /api/v1/pods returned not an array: null",
        );

        await fetchMock.resolveSpecific(
          ["http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500"],
          createMockResponseFromString(
            "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500",
            JSON.stringify({ items: [] }),
          ),
        );
        await rejection;
      });

      it("rejects instead of resolving to an empty list when the request resolves with an empty body", async () => {
        const rejection = expect(listRequest).rejects.toThrow(
          "GET multiple request to /api/v1/pods returned not an array: null",
        );

        await fetchMock.resolveSpecific(
          ["http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500"],
          createMockResponseFromString("http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500", ""),
        );
        await rejection;
      });
    });

    describe("when listing pods with descriptor with namespace=''", () => {
      let listRequest: Promise<Pod[] | null>;

      beforeEach(async () => {
        listRequest = api.list({
          namespace: "",
        });

        await flushPromises();
      });

      it("should request that the pods from all namespaces", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "GET",
          },
        ]);
      });

      describe("when the request resolves with empty data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/pods?limit=500",
              JSON.stringify({
                kind: "PodList",
                apiVersion: "v1",
                metadata: {},
                items: [],
              }),
            ),
          );
        });

        it("the call should resolve to an empty list", async () => {
          expect(await listRequest).toEqual([]);
        });
      });
    });

    describe("when listing pods with descriptor with namespace='default'", () => {
      let listRequest: Promise<Pod[] | null>;

      beforeEach(async () => {
        listRequest = api.list({
          namespace: "default",
        });

        await flushPromises();
      });

      it("should request that the pods from just the default namespace", () => {
        expect(fetchMock.mock.lastCall).toMatchObject([
          "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?limit=500",
          {
            headers: {
              "content-type": "application/json",
            },
            method: "GET",
          },
        ]);
      });

      describe("when the request resolves with empty data", () => {
        beforeEach(async () => {
          await fetchMock.resolveSpecific(
            ["http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?limit=500"],
            createMockResponseFromString(
              "http://127.0.0.1:9999/api-kube/api/v1/namespaces/default/pods?limit=500",
              JSON.stringify({
                kind: "PodList",
                apiVersion: "v1",
                metadata: {},
                items: [],
              }),
            ),
          );
        });

        it("the call should resolve to an empty list", async () => {
          expect(await listRequest).toEqual([]);
        });
      });
    });
  });

  describe("listing pods in pages", () => {
    const base = "http://127.0.0.1:9999/api-kube/api/v1/pods";
    const firstPage = `${base}?limit=500`;
    const pageAfter = (token: string) => `${base}?limit=500&continue=${token}`;

    const podList = (
      names: string[],
      { token, resourceVersion = "100" }: { token?: string; resourceVersion?: string } = {},
    ) =>
      JSON.stringify({
        kind: "PodList",
        apiVersion: "v1",
        metadata: { resourceVersion, ...(token ? { continue: token } : {}) },
        items: names.map((name) => ({
          apiVersion: "v1",
          kind: "Pod",
          metadata: {
            name,
            namespace: "default",
            uid: `uid-${name}`,
            resourceVersion: "1",
            selfLink: `/api/v1/namespaces/default/pods/${name}`,
          },
        })),
      });

    const expired = JSON.stringify({
      kind: "Status",
      apiVersion: "v1",
      metadata: {},
      status: "Failure",
      message: "The provided continue parameter is too old to display a consistent list result.",
      reason: "Expired",
      code: 410,
    });

    const respond = async (url: string, body: string, status = 200) => {
      await fetchMock.resolveSpecific([url], createMockResponseFromString(url, body, status));
      await flushPromises();
    };

    const requestedUrls = () => fetchMock.mock.calls.map(([url]) => url);
    const names = async (request: Promise<Pod[] | null>) => (await request)?.map((pod) => pod.getName());

    let api: PodApi;

    beforeEach(() => {
      api = new PodApi({
        logDebug: logger.debug,
        logError: logger.error,
        logInfo: logger.info,
        logWarn: logger.error,
        maybeKubeApi: kubeJsonApi,
      });
    });

    it("requests the pages with limit and continue and resolves with their items in order", async () => {
      const request = api.list();

      await flushPromises();
      await respond(firstPage, podList(["a", "b"], { token: "token-1" }));
      await respond(pageAfter("token-1"), podList(["c", "d"], { token: "token-2" }));
      await respond(pageAfter("token-2"), podList(["e"]));

      expect(await names(request)).toEqual(["a", "b", "c", "d", "e"]);
      expect(requestedUrls()).toEqual([firstPage, pageAfter("token-1"), pageAfter("token-2")]);
    });

    it("records the resource version of a list with a key of its own under the key only", async () => {
      api.setResourceVersion("", "7");

      const request = api.list({ resourceVersionKey: "object//a" });

      await flushPromises();
      await respond(firstPage, podList(["a"], { resourceVersion: "100" }));

      expect(await names(request)).toEqual(["a"]);
      expect(api.getResourceVersion("object//a")).toBe("100");
      expect(api.getResourceVersion("")).toBe("7");
    });

    it("leaves unset the resource version of the namespace that a list with a key of its own does not record", async () => {
      const request = api.list({ namespace: "", resourceVersionKey: "object//a" });

      await flushPromises();
      await respond(firstPage, podList(["a"], { resourceVersion: "100" }));
      await request;

      expect(api.getResourceVersion("")).toBeUndefined();
    });

    it("records the resource version of the list only once the last page has arrived, and the watch starts from it", async () => {
      const request = api.list();

      await flushPromises();
      await respond(firstPage, podList(["a"], { token: "token-1", resourceVersion: "100" }));

      expect(api.getResourceVersion("")).toBeUndefined();

      await respond(pageAfter("token-1"), podList(["b"], { resourceVersion: "100" }));
      await request;

      expect(api.getResourceVersion("")).toBe("100");
      expect(api.getWatchUrl("")).toBe("/api/v1/pods?watch=1&resourceVersion=100&allowWatchBookmarks=true");
    });

    it("ends after one request when the response has no continue token", async () => {
      const request = api.list();

      await flushPromises();
      await respond(firstPage, podList(["a", "b"]));

      expect(await names(request)).toEqual(["a", "b"]);
      expect(requestedUrls()).toEqual([firstPage]);
    });

    it("makes one request with the caller's own limit and resolves with that page only", async () => {
      const request = api.list({}, { limit: 1 });
      const url = `${base}?limit=1`;

      await flushPromises();
      await respond(url, podList(["a"], { token: "token-1" }));

      expect(await names(request)).toEqual(["a"]);
      expect(requestedUrls()).toEqual([url]);
    });

    it("keeps the selectors on every page and leaves the resource version out of the continued ones", async () => {
      const request = api.list({}, { labelSelector: "app=web", resourceVersion: "5" });
      const first = `${base}?labelSelector=app%3Dweb&resourceVersion=5&limit=500`;
      const second = `${base}?labelSelector=app%3Dweb&limit=500&continue=token-1`;

      await flushPromises();
      await respond(first, podList(["a"], { token: "token-1" }));
      await respond(second, podList(["b"]));

      expect(await names(request)).toEqual(["a", "b"]);
      expect(requestedUrls()).toEqual([first, second]);
    });

    it("passes the same request options, abort signal included, to every page", async () => {
      const controller = new AbortController();
      const request = api.list({ reqInit: { signal: controller.signal } });

      await flushPromises();
      await respond(firstPage, podList(["a"], { token: "token-1" }));
      await respond(pageAfter("token-1"), podList(["b"]));
      await request;

      expect(fetchMock.mock.calls.map(([, init]) => init?.signal)).toEqual([controller.signal, controller.signal]);
    });

    it("stops between pages when the load is aborted", async () => {
      const controller = new AbortController();
      const request = api.list({ reqInit: { signal: controller.signal } });
      const rejection = expect(request).rejects.toMatchObject({ name: "AbortError" });

      await flushPromises();
      controller.abort();
      await respond(firstPage, podList(["a"], { token: "token-1" }));

      await rejection;
      expect(requestedUrls()).toEqual([firstPage]);
    });

    it("starts the list again when a continue token has expired", async () => {
      const request = api.list();

      await flushPromises();
      await respond(firstPage, podList(["a"], { token: "token-1", resourceVersion: "100" }));
      await respond(pageAfter("token-1"), expired, 410);
      await respond(firstPage, podList(["a", "b"], { token: "token-2", resourceVersion: "200" }));
      await respond(pageAfter("token-2"), podList(["c"], { resourceVersion: "200" }));

      expect(await names(request)).toEqual(["a", "b", "c"]);
      expect(requestedUrls()).toEqual([firstPage, pageAfter("token-1"), firstPage, pageAfter("token-2")]);
      expect(api.getResourceVersion("")).toBe("200");
    });

    it("rejects when the continue token expires a second time", async () => {
      const request = api.list();
      const rejection = expect(request).rejects.toMatchObject({ code: 410 });

      await flushPromises();
      await respond(firstPage, podList(["a"], { token: "token-1" }));
      await respond(pageAfter("token-1"), expired, 410);
      await respond(firstPage, podList(["a"], { token: "token-2" }));
      await respond(pageAfter("token-2"), expired, 410);

      await rejection;
      expect(requestedUrls()).toHaveLength(4);
      expect(api.getResourceVersion("")).toBeUndefined();
    });

    it("does not start again on a 410 of the first page", async () => {
      const request = api.list();
      const rejection = expect(request).rejects.toMatchObject({ code: 410 });

      await flushPromises();
      await respond(firstPage, expired, 410);

      await rejection;
      expect(requestedUrls()).toEqual([firstPage]);
    });

    it("rejects, without part of the items, when a later page fails", async () => {
      const request = api.list();
      const rejection = expect(request).rejects.toMatchObject({ code: 500 });

      await flushPromises();
      await respond(firstPage, podList(["a"], { token: "token-1" }));
      await respond(
        pageAfter("token-1"),
        JSON.stringify({ kind: "Status", apiVersion: "v1", status: "Failure", reason: "InternalError", code: 500 }),
        500,
      );

      await rejection;
      expect(requestedUrls()).toEqual([firstPage, pageAfter("token-1")]);
      expect(api.getResourceVersion("")).toBeUndefined();
    });

    it("rejects when a page with a continue token has no list of items", async () => {
      const request = api.list();
      const rejection = expect(request).rejects.toThrow(
        "GET multiple request to /api/v1/pods returned a page without a list of items",
      );

      await flushPromises();
      await respond(
        firstPage,
        JSON.stringify({ kind: "PodList", apiVersion: "v1", metadata: { resourceVersion: "1", continue: "token-1" } }),
      );

      await rejection;
    });
  });
});
