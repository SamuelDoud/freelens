/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { namespaceApiInjectable } from "@freelensapp/kube-api-specifics";
import { Namespace } from "@freelensapp/kube-object";
import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import { act, fireEvent } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import navigateToNamespacesInjectable from "../../../common/front-end-routing/routes/cluster/namespaces/navigate-to-namespaces.injectable";
import kubeObjectDeleteServiceInjectable from "../../../renderer/components/kube-object-menu/kube-object-delete-service.injectable";
import namespaceStoreInjectable from "../../../renderer/components/namespaces/store.injectable";
import { getApplicationBuilder } from "../../../renderer/components/test-utils/get-application-builder";

import type { KubeObject } from "@freelensapp/kube-object";

import type { RenderResult } from "@testing-library/react";

import type { NamespaceStore } from "../../../renderer/components/namespaces/store";

describe("cancelling the removal of the selected namespaces", () => {
  let rendered: RenderResult;
  const selected = observable.set<string>();
  let deletions: string[];
  let finishDeletion: (result: "succeeded" | "cancelled") => void;
  let showInfo: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    deletions = [];
    showInfo = vi.fn();
    runInAction(() => selected.replace(["a", "b", "c"]));

    const namespaces = ["a", "b", "c"].map(
      (name) =>
        new Namespace({
          apiVersion: "v1",
          kind: "Namespace",
          metadata: { name, resourceVersion: "1", selfLink: `/api/v1/namespaces/${name}`, uid: name },
        }),
    );
    const isSelected = (namespace: Namespace) => selected.has(namespace.getName());
    const builder = getApplicationBuilder();

    builder.setEnvironmentToClusterFrame();
    builder.afterWindowStart(() => {
      builder.allowKubeResource({ apiName: "namespaces", group: "" });
    });
    builder.beforeWindowStart(({ windowDi }) => {
      windowDi.override(showInfoNotificationInjectable, () => showInfo as never);
      windowDi.override(
        namespaceStoreInjectable,
        () =>
          ({
            isLoaded: true,
            contextNamespaces: ["a", "b", "c"],
            areAllSelectedImplicitly: true,
            allowedNamespaces: ["a", "b", "c"],
            contextItems: namespaces,
            items: namespaces,
            api: windowDi.inject(namespaceApiInjectable),
            getByPath: () => undefined,
            getTotalCount: () => 3,
            isSelected,
            isSelectedAll: () => false,
            pickOnlySelected: (items: Namespace[]) => items.filter(isSelected),
            clearSelected: () => {},
            unselect: (namespace: Namespace) => runInAction(() => selected.delete(namespace.getName())),
          }) as unknown as NamespaceStore,
      );
      windowDi.override(
        kubeObjectDeleteServiceInjectable,
        () =>
          ({
            delete: (namespace: KubeObject) => {
              deletions.push(namespace.getName());

              return new Promise((resolve) => {
                finishDeletion = (result) => resolve({ outcome: { result } });
              });
            },
          }) as never,
      );
    });
    rendered = await builder.render();

    act(() => builder.applicationWindow.only.di.inject(navigateToNamespacesInjectable)());
    act(() => {
      fireEvent.click(rendered.baseElement.querySelector(".AddRemoveButtons .remove-button")!);
    });
    await act(async () => rendered.getByTestId("confirm").click());
  });

  it("does not delete the next one, keeps the rest selected and says how many were deleted", async () => {
    await act(async () => rendered.getByText("Cancel").click());
    await act(async () => finishDeletion("succeeded"));

    expect(deletions).toEqual(["a"]);
    expect([...selected]).toEqual(["b", "c"]);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      "Cancelled. 1 of 3 items was already removed. The other 2 were not and are still selected.",
    );
  });

  it("stops at a no to the question about one of them", async () => {
    await act(async () => finishDeletion("succeeded"));
    await act(async () => finishDeletion("cancelled"));

    expect(deletions).toEqual(["a", "b"]);
    expect([...selected]).toEqual(["b", "c"]);
  });
});
