/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import directoryForKubeConfigsInjectable from "../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import fetchInjectable from "../../common/fetch/fetch.injectable";
import { changeOfApiWrite } from "../../features/change-records/renderer/api-writes";
import routeApiWritesInjectable from "../../features/change-records/renderer/route-api-writes.injectable";
import { createMockResponseFromString } from "../../test-utils/mock-responses";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import storesAndApisCanBeCreatedInjectable from "../stores-apis-can-be-created.injectable";
import apiKubeInjectable from "./api-kube.injectable";

import type { KubeJsonApi } from "@freelensapp/kube-api";

const configMap = "/api/v1/namespaces/a/configmaps/c";
const eviction = "/api/v1/namespaces/a/pods/p/eviction";

describe("the dry runs that an extension sends through the frame's API", () => {
  let apiKube: KubeJsonApi;
  let sent: { method?: string; url: string; body: unknown }[];
  let changes: string[];

  beforeEach(() => {
    const di = getDiForUnitTesting();

    sent = [];
    changes = [];
    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(fetchInjectable, () =>
      vi.fn(async (url, init) => {
        sent.push({
          method: init?.method,
          url: String(url),
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        });

        return createMockResponseFromString(String(url), "{}");
      }),
    );
    di.override(routeApiWritesInjectable, () => (write) => {
      const change = changeOfApiWrite(write, []);

      if (change) changes.push(change.summary);

      return change && Promise.resolve({});
    });
    apiKube = di.inject(apiKubeInjectable);
  });

  const url = (path: string) => expect.stringMatching(new RegExp(`${path.replace("?", "\\?")}$`));

  // With a body, the API server ignores the query of a DELETE: without dryRun in the body it deletes the object.
  it.each([
    ["the query", configMap, { query: { dryRun: "All" }, data: { propagationPolicy: "Orphan" } }],
    ["the query as a list", configMap, { query: { dryRun: ["All"] }, data: { propagationPolicy: "Orphan" } }],
    ["the path", `${configMap}?dryRun=All`, { data: { propagationPolicy: "Orphan" } }],
  ])("says in the body of a delete that it is one, when only %s does", async (_, path, params) => {
    await apiKube.del(path, params as never);

    expect(changes).toEqual([]);
    expect(sent).toEqual([
      { method: "DELETE", url: url(`${configMap}?dryRun=All`), body: { propagationPolicy: "Orphan", dryRun: ["All"] } },
    ]);
  });

  it("says so in an empty body, which the API server reads as well", async () => {
    await apiKube.del(configMap, { query: { dryRun: "All" }, data: {} } as never);

    expect(sent[0].body).toEqual({ dryRun: ["All"] });
  });

  it("keeps a value that the API server refuses, so that it does", async () => {
    await apiKube.del(configMap, { query: { dryRun: "true" }, data: {} } as never);

    expect(sent[0].body).toEqual({ dryRun: ["true"] });
  });

  it("sends a delete without a body, one whose body says it, and other writes as they are", async () => {
    const options = { kind: "DeleteOptions", dryRun: ["All"] };
    const evictionBody = { kind: "Eviction", deleteOptions: { gracePeriodSeconds: 0 } };

    await apiKube.del(configMap, { query: { dryRun: "All" } });
    await apiKube.del(configMap, { query: { dryRun: "All" }, data: options } as never);
    await apiKube.post(eviction, { query: { dryRun: "All" }, data: evictionBody } as never);
    await apiKube.put(configMap, { query: { dryRun: "All" }, data: { kind: "ConfigMap" } } as never);

    expect(sent.map(({ body }) => body)).toEqual([undefined, options, evictionBody, { kind: "ConfigMap" }]);
    expect(changes).toEqual([]);
  });

  it("does not send what is a change past the pipeline", async () => {
    await apiKube.del(configMap, { data: { propagationPolicy: "Orphan" } } as never);

    expect(sent).toEqual([]);
    expect(changes).toEqual(["Delete Configmaps a/c"]);
  });
});
