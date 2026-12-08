/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { aksProvider } from "../providers/aks/common/aks-provider";
import { eksProvider } from "../providers/eks/common/eks-provider";
import { genericProvider } from "../providers/generic/common/generic-provider";
import { gkeProvider } from "../providers/gke/common/gke-provider";
import { controlPlanePages, controlPlaneViewName, isPagePublished, pageOfComponent } from "./pages";
import { notPublishedOf } from "./provider";

import type { ControlPlaneProvider } from "./provider";

const shownPages = (provider: ControlPlaneProvider) =>
  controlPlanePages.filter((page) => isPagePublished(page, notPublishedOf(provider))).map(({ id }) => id);

describe("the Control plane's pages", () => {
  it("show every component of the catalog on exactly one page", () => {
    expect(pageOfComponent("scheduler").path).toBe("/control-plane/scheduler");
    expect(pageOfComponent("health").id).toBe("overview");
    expect(pageOfComponent("resources").id).toBe("overview");
  });

  it("are named for open_view after their path", () => {
    expect(controlPlanePages.map(controlPlaneViewName)).toEqual([
      "control-plane",
      "control-plane-api-server",
      "control-plane-flow-control",
      "control-plane-storage",
      "control-plane-scheduler",
      "control-plane-controller-manager",
      "control-plane-webhooks",
    ]);
  });

  it("are all shown before the provider is known", () => {
    expect(controlPlanePages.filter((page) => isPagePublished(page, undefined))).toHaveLength(controlPlanePages.length);
  });

  it("leave out a part the provider publishes nothing of", () => {
    const all = ["overview", "apiserver", "flowcontrol", "storage", "scheduler", "controller-manager", "webhooks"];
    const withoutControllerManager = all.filter((id) => id !== "controller-manager");

    expect(shownPages(eksProvider)).toEqual(all);
    expect(shownPages(gkeProvider)).toEqual(all);
    expect(shownPages(aksProvider)).toEqual(withoutControllerManager);
    expect(shownPages(genericProvider)).toEqual(withoutControllerManager);
  });

  it("never show the database's quota or etcd's own metrics on EKS", () => {
    expect(notPublishedOf(eksProvider)).toEqual(
      expect.arrayContaining(["storage.dbUsagePercent", "etcd.hasLeader", "etcd.leaderChanges"]),
    );
  });
});
