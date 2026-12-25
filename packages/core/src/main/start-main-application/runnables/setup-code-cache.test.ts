/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it } from "vitest";
import electronAppInjectable from "../../electron-app/electron-app.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import setupCodeCacheInjectable from "./setup-code-cache.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

describe("setting up the code cache", () => {
  let di: DiContainer;

  const disabledFeatures = () => di.inject(electronAppInjectable).commandLine.getSwitchValue("disable-features");

  beforeEach(() => {
    di = getDiForUnitTesting();
  });

  it("turns off the feature of Chromium that keeps module scripts from using it", () => {
    di.inject(setupCodeCacheInjectable).run();

    expect(disabledFeatures()).toBe("BackgroundResourceFetch");
  });

  it("keeps the features the user has turned off", () => {
    di.inject(electronAppInjectable).commandLine.appendSwitch("disable-features", "SomeFeature,SomeOtherFeature");
    di.inject(setupCodeCacheInjectable).run();

    expect(disabledFeatures()).toBe("SomeFeature,SomeOtherFeature,BackgroundResourceFetch");
  });
});
