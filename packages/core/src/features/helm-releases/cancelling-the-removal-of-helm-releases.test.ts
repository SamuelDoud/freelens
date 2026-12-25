/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import { act, fireEvent } from "@testing-library/react";
import { computed, observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import navigateToHelmReleasesInjectable from "../../common/front-end-routing/routes/cluster/helm/releases/navigate-to-helm-releases.injectable";
import releasesInjectable from "../../renderer/components/helm-releases/releases.injectable";
import removableReleasesInjectable from "../../renderer/components/helm-releases/removable-releases.injectable";
import { toHelmRelease } from "../../renderer/components/helm-releases/to-helm-release";
import { getApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";

import type { RenderResult } from "@testing-library/react";

describe("cancelling the removal of the selected Helm releases", () => {
  const selected = observable.set(["a", "b", "c"]);
  let rendered: RenderResult;
  let uninstalls: string[];
  let finishUninstall: () => void;
  let showInfo: ReturnType<typeof vi.fn>;

  const removable = (name: string) => ({
    ...toHelmRelease({
      app_version: "1",
      name,
      namespace: "default",
      chart: "chart-1.0.0",
      status: "deployed",
      updated: "2025-01-01T00:00:00+0000",
      revision: "1",
    }),
    toggle: () => {},
    get isSelected() {
      return selected.has(name);
    },
    delete: () => {
      uninstalls.push(name);

      return new Promise<void>((resolve) => {
        finishUninstall = () => {
          runInAction(() => selected.delete(name));
          resolve();
        };
      });
    },
  });

  beforeEach(async () => {
    uninstalls = [];
    showInfo = vi.fn();
    runInAction(() => selected.replace(["a", "b", "c"]));

    const builder = getApplicationBuilder();

    builder.setEnvironmentToClusterFrame();
    builder.beforeWindowStart(({ windowDi }) => {
      const releases = ["a", "b", "c"].map(removable);

      windowDi.override(showInfoNotificationInjectable, () => showInfo as never);
      windowDi.override(
        releasesInjectable,
        () => ({ value: computed(() => releases), pending: computed(() => false), invalidate: () => {} }) as never,
      );
      windowDi.override(removableReleasesInjectable, () => computed(() => releases) as never);
    });
    rendered = await builder.render();
    act(() => builder.applicationWindow.only.di.inject(navigateToHelmReleasesInjectable)());
    act(() => {
      fireEvent.click(rendered.baseElement.querySelector(".AddRemoveButtons .remove-button")!);
    });
    await act(async () => rendered.getByTestId("confirm").click());
  });

  it("uninstalls one after the other", async () => {
    expect(uninstalls).toEqual(["a"]);
    expect(rendered.getByTestId("confirmation-dialog")).toHaveTextContent("Removing 3 items…");

    for (const _ of ["a", "b", "c"]) await act(async () => finishUninstall());

    expect(uninstalls).toEqual(["a", "b", "c"]);
    expect(showInfo).not.toHaveBeenCalled();
    expect(rendered.queryByTestId("confirmation-dialog")).toBeNull();
  });

  it("does not uninstall the next one, and says how many were", async () => {
    await act(async () => rendered.getByText("Cancel").click());
    await act(async () => finishUninstall());

    expect(uninstalls).toEqual(["a"]);
    expect([...selected]).toEqual(["b", "c"]);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      "Cancelled. 1 of 3 items was already removed. The other 2 were not and are still selected.",
    );
  });
});
