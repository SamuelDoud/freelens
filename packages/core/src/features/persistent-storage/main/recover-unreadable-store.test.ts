/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it } from "vitest";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import fsInjectable from "../../../common/fs/fs.injectable";
import { getDiForUnitTesting } from "../../../main/getDiForUnitTesting";
import favoritesStateInjectable from "../../favorites/common/state.injectable";
import favoritesPersistentStorageInjectable from "../../favorites/common/storage.injectable";
import userPreferencesPersistentStorageInjectable from "../../user-preferences/common/storage.injectable";
import unreadableStoreNoticesInjectable from "./unreadable-store-notices.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

const dir = "/some-directory-for-user-data";
const storeFile = `${dir}/freelens-favorites-store.json`;

const getFs = (di: DiContainer) => di.inject(fsInjectable);

describe("an unreadable settings store", () => {
  let di: DiContainer;
  let fs: ReturnType<typeof getFs>;

  const load = () => di.inject(favoritesPersistentStorageInjectable).loadAndStartSyncing();
  const backups = async () =>
    ((await fs.readdir(dir)) as string[]).filter((name) => name.startsWith("freelens-favorites-store.json.corrupt-"));

  beforeEach(async () => {
    di = getDiForUnitTesting();
    di.override(directoryForUserDataInjectable, () => dir);
    fs = getFs(di);
    await fs.ensureDir(dir);
  });

  const cases: [string, () => void | Promise<void>][] = [
    ["truncated JSON", () => fs.writeFileSync(storeFile, "{")],
    ["an empty file", () => fs.writeFileSync(storeFile, "")],
    ["an array", () => fs.writeFileSync(storeFile, "[]")],
    ["a string", () => fs.writeFileSync(storeFile, '"x"')],
    ["a directory", () => fs.ensureDirSync(storeFile)],
    ["a known list of the wrong type", () => fs.writeFileSync(storeFile, '{"items":5}')],
    ["a known flag of the wrong type", () => fs.writeFileSync(storeFile, '{"items":[],"useShortNames":"yes"}')],
  ];

  describe.each(cases)("given %s", (_name, arrange) => {
    beforeEach(async () => {
      await arrange();
      load();
    });

    it("starts with the defaults", () => {
      expect(di.inject(favoritesStateInjectable).get().items).toEqual([]);
    });

    it("keeps the file under a .corrupt- name", async () => {
      expect(await backups()).toHaveLength(1);
      expect(fs.pathExistsSync(storeFile)).toBe(false);
    });

    it("queues one notice naming both paths", async () => {
      const notices = di.inject(unreadableStoreNoticesInjectable);

      expect(notices).toHaveLength(1);
      expect(notices[0].filePath).toBe(storeFile);
      expect(notices[0].backupPath).toBe(`${dir}/${(await backups())[0]}`);
    });
  });

  it("keeps the user's settings aside when their group is not an object", async () => {
    const userStoreFile = `${dir}/lens-user-store.json`;

    fs.writeFileSync(userStoreFile, '{"preferences":5}');

    di.inject(userPreferencesPersistentStorageInjectable).loadAndStartSyncing();

    expect(
      ((await fs.readdir(dir)) as string[]).filter((name) => name.startsWith("lens-user-store.json.corrupt-")),
    ).toHaveLength(1);
    expect(di.inject(unreadableStoreNoticesInjectable)).toHaveLength(1);
  });

  it("leaves settings whose known keys are missing or null alone", async () => {
    fs.writeFileSync(storeFile, JSON.stringify({ items: null }));

    load();

    expect(await backups()).toEqual([]);
  });

  it("leaves a valid settings object alone", async () => {
    fs.writeFileSync(storeFile, JSON.stringify({ useShortNames: false, items: [] }));

    load();

    expect(await backups()).toEqual([]);
    expect(di.inject(unreadableStoreNoticesInjectable)).toEqual([]);
    expect(di.inject(favoritesStateInjectable).get().useShortNames).toBe(false);
  });

  it("fails with the path when the file cannot be set aside", () => {
    const realFs = getDiForUnitTesting().inject(fsInjectable);

    realFs.ensureDirSync(dir);
    realFs.writeFileSync(storeFile, "{");
    di = getDiForUnitTesting();
    di.override(directoryForUserDataInjectable, () => dir);
    di.override(fsInjectable, () => ({
      ...realFs,
      renameSync: () => {
        throw new Error("EACCES");
      },
    }));

    expect(load).toThrow(storeFile);
  });
});
