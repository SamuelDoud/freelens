/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import getConfigurationFileModelInjectable from "../../../main/get-configuration-file-model/get-configuration-file-model.injectable";
import { getDiForUnitTesting } from "../../../main/getDiForUnitTesting";
import favoritesStateInjectable from "../../favorites/common/state.injectable";
import favoritesPersistentStorageInjectable from "../../favorites/common/storage.injectable";
import userPreferencesPersistentStorageInjectable from "../../user-preferences/common/storage.injectable";
import unreadableStoreNoticesInjectable from "./unreadable-store-notices.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

describe("an unreadable settings store", () => {
  let di: DiContainer;
  let dir: string;
  let storeFile: string;

  const load = () => di.inject(favoritesPersistentStorageInjectable).loadAndStartSyncing();
  const backups = (configName = "freelens-favorites-store") =>
    fs.readdirSync(dir).filter((name) => name.startsWith(`${configName}.json.broken-`));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "freelens-recover-config-file-"));
    storeFile = path.join(dir, "freelens-favorites-store.json");
    di = getDiForUnitTesting();
    di.unoverride(getConfigurationFileModelInjectable);
    di.permitSideEffects(getConfigurationFileModelInjectable);
    di.override(directoryForUserDataInjectable, () => dir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cases: [string, () => void][] = [
    ["truncated JSON", () => fs.writeFileSync(storeFile, "{")],
    ["an empty file", () => fs.writeFileSync(storeFile, "")],
    ["an array", () => fs.writeFileSync(storeFile, "[]")],
    ["a string", () => fs.writeFileSync(storeFile, '"x"')],
    ["a directory", () => fs.mkdirSync(storeFile)],
    ["a known list of the wrong type", () => fs.writeFileSync(storeFile, '{"items":5}')],
    ["a known flag of the wrong type", () => fs.writeFileSync(storeFile, '{"items":[],"useShortNames":"yes"}')],
  ];

  describe.each(cases)("given %s", (_name, arrange) => {
    beforeEach(() => {
      arrange();
      load();
    });

    it("starts with the defaults", () => {
      expect(di.inject(favoritesStateInjectable).get().items).toEqual([]);
    });

    it("keeps the file under a .broken- name", () => {
      expect(backups()).toHaveLength(1);
    });

    it("queues one notice naming both paths", () => {
      const notices = di.inject(unreadableStoreNoticesInjectable);

      expect(notices).toHaveLength(1);
      expect(notices[0].filePath).toBe(storeFile);
      expect(notices[0].backupPath).toBe(path.join(dir, backups()[0]));
    });
  });

  it("keeps the user's settings aside when their group is not an object", () => {
    fs.writeFileSync(path.join(dir, "lens-user-store.json"), '{"preferences":5}');

    di.inject(userPreferencesPersistentStorageInjectable).loadAndStartSyncing();

    expect(backups("lens-user-store")).toHaveLength(1);
    expect(di.inject(unreadableStoreNoticesInjectable)).toHaveLength(1);
  });

  it("leaves settings whose known keys are missing or null alone", () => {
    fs.writeFileSync(storeFile, JSON.stringify({ items: null }));

    load();

    expect(backups()).toEqual([]);
  });

  it("leaves a valid settings object alone", () => {
    fs.writeFileSync(storeFile, JSON.stringify({ useShortNames: false, items: [] }));

    load();

    expect(backups()).toEqual([]);
    expect(di.inject(unreadableStoreNoticesInjectable)).toEqual([]);
    expect(di.inject(favoritesStateInjectable).get().useShortNames).toBe(false);
  });

  it("fails with the path when the file cannot be set aside", () => {
    fs.writeFileSync(storeFile, "{");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("EACCES");
    });

    expect(load).toThrow(storeFile);
  });
});
