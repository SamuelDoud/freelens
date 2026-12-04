/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { configMapApiInjectable } from "@freelensapp/kube-api-specifics";
import { observable, reaction, runInAction } from "mobx";
import { describe, expect, it } from "vitest";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import checkStoresInjectable from "./check-stores.injectable";
import customChecksInjectable, { sharedCheckKey, sharedCheckLabel } from "./custom-checks.injectable";

const checkText = (name: string) => `apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: ${name}
spec:
  title: A check
  severity: info
  remedy: Fix it
  resources: [Pod]
  problem: "true"
`;

const configMap = (name: string, data: Record<string, string>, shared = true) => ({
  metadata: { name, namespace: "default", labels: shared ? { [sharedCheckLabel]: "true" } : {} },
  data,
});

describe("custom checks shared in the cluster", () => {
  it("parses a ConfigMap again only when its text changes", () => {
    const items = observable.array<unknown>([configMap("one", { [sharedCheckKey]: checkText("first") })], {
      deep: false,
    });
    const di = getDiForUnitTesting();

    di.override(configMapApiInjectable, () => ({}) as never);
    di.override(checkStoresInjectable, () => ({ configMaps: { items } }) as never);

    const { definitions } = di.inject(customChecksInjectable);
    let notified = 0;
    const dispose = reaction(
      () => definitions.get(),
      () => notified++,
    );
    const before = definitions.get();

    runInAction(() => items.push(configMap("other", { unrelated: "x" }), configMap("not-shared", {}, false)));

    expect(definitions.get()).toBe(before);
    expect(notified).toBe(0);

    runInAction(() => items.splice(0, 1, configMap("one", { [sharedCheckKey]: checkText("second") })));

    expect(definitions.get().map((check) => check.id)).toEqual(["cluster/default/one/second"]);
    dispose();
  });
});
