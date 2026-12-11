/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { runInAction } from "mobx";
import { describe, expect, it } from "vitest";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { getDiForUnitTesting } from "../../../main/getDiForUnitTesting";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import crashStoreInjectable from "./crash-store.injectable";
import recordCrashInjectable from "./record-crash.injectable";

describe("recording a crash", () => {
  it("leaves it to be offered", async () => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-data");
    runInAction(() => {
      di.inject(userPreferencesStateInjectable).offerCrashReports = true;
    });

    await di.inject(recordCrashInjectable)({ process: "gpu", reason: "crashed", exitCode: 1 });

    expect(await di.inject(crashStoreInjectable).takeNew()).toHaveLength(1);
  });

  it("offers nothing when the user turned crash reports off", async () => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-data");

    runInAction(() => {
      di.inject(userPreferencesStateInjectable).offerCrashReports = false;
    });
    await di.inject(recordCrashInjectable)({ process: "gpu", reason: "crashed", exitCode: 1 });

    expect(await di.inject(crashStoreInjectable).takeNew()).toEqual([]);
  });
});
