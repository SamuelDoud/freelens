/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { computed } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import directoryForUserDataInjectable from "../../../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import hostedClusterIdInjectable from "../../../../cluster-frame-context/hosted-cluster-id.injectable";
import { getDiForUnitTesting } from "../../../../getDiForUnitTesting";
import dockStoreInjectable from "../../dock/store.injectable";
import callForLogsInjectable from "../call-for-logs.injectable";
import createPodLogsTabInjectable from "../create-pod-logs-tab.injectable";
import getLogTabDataInjectable from "../get-log-tab-data.injectable";
import getRandomIdForPodLogsTabInjectable from "../get-random-id-for-pod-logs-tab.injectable";
import logStoreInjectable from "../store.injectable";
import { dockerPod } from "./pod.mock";

import type { DiContainer } from "@ogre-tools/injectable";

describe("closing a logs tab", () => {
  const line = "2026-01-01T00:00:00Z some line";
  let di: DiContainer;

  const openTab = async () => {
    const tabId = di.inject(createPodLogsTabInjectable)({
      selectedPod: dockerPod,
      selectedContainer: dockerPod.getContainers()[0],
    });

    await di.inject(logStoreInjectable).load(
      tabId,
      computed(() => [dockerPod]),
      computed(() => di.inject(getLogTabDataInjectable)(tabId)),
    );

    return tabId;
  };

  beforeEach(() => {
    let tabs = 0;

    vi.useFakeTimers();
    di = getDiForUnitTesting();

    di.override(hostedClusterIdInjectable, () => "some-cluster-id");
    di.override(directoryForUserDataInjectable, () => "some-directory-for-user-data");
    di.override(getRandomIdForPodLogsTabInjectable, () => () => `tab-${++tabs}`);
    di.override(callForLogsInjectable, () => async () => line);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops the lines of the tab and keeps those of the other tabs", async () => {
    const logStore = di.inject(logStoreInjectable);
    const closedTabId = await openTab();
    const otherTabId = await openTab();

    expect(logStore.getLogs(closedTabId)).toEqual([line]);

    di.inject(dockStoreInjectable).closeTab(closedTabId);

    expect(logStore.getLogs(closedTabId)).toEqual([]);
    expect(logStore.getLogs(otherTabId)).toEqual([line]);
  });
});
