/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sidebarItemInjectionToken } from "@freelensapp/cluster-sidebar";
import { describe, expect, it } from "vitest";
import { getApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";

import type { DiContainer } from "@ogre-tools/injectable";

describe("cluster - sidebar sub-items", () => {
  it("have no icons: only top-level items do", async () => {
    const builder = getApplicationBuilder();
    let windowDi: DiContainer | undefined;

    builder.setEnvironmentToClusterFrame();
    builder.beforeWindowStart((utils) => {
      windowDi = utils.windowDi;
    });
    await builder.render();

    const items = windowDi?.injectMany(sidebarItemInjectionToken) ?? [];
    const withIcon = items.filter((item) => item.parentId && item.getIcon).map((item) => String(item.title));

    expect(items.length).toBeGreaterThan(0);
    expect(withIcon).toEqual([]);
  });
});
