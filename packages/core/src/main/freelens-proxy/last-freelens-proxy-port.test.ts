/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import directoryForUserDataInjectable from "../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { buildVersionStateInjectable } from "../../features/vars/build-version/main/init.injectable";
import readFileInjectable from "../fs/read-file.injectable";
import writeFileInjectable from "../fs/write-file.injectable";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import lastFreelensProxyPortInjectable from "./last-freelens-proxy-port.injectable";

describe("the last port of the Freelens proxy", () => {
  let files: Map<string, string>;
  const writeFile = vi.fn();

  const runOfVersion = (version: string) => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/user-data");
    di.override(buildVersionStateInjectable, () => version);
    di.override(readFileInjectable, () => async (path: string) => {
      const content = files.get(path);

      if (content === undefined) throw new Error("ENOENT");

      return content;
    });
    di.override(writeFileInjectable, () => writeFile);

    return di.inject(lastFreelensProxyPortInjectable);
  };

  beforeEach(() => {
    files = new Map();
    writeFile.mockReset();
    writeFile.mockImplementation(async (path: string, content: string) => void files.set(path, content));
  });

  it("is unknown in the first run", async () => {
    expect(await runOfVersion("1.0.0").get()).toBeUndefined();
  });

  it("is known in the next run of the same version", async () => {
    await runOfVersion("1.0.0").set(45678);

    expect(await runOfVersion("1.0.0").get()).toBe(45678);
  });

  it("is unknown in the first run of another version", async () => {
    await runOfVersion("1.0.0").set(45678);

    expect(await runOfVersion("1.0.1").get()).toBeUndefined();
  });

  it.each(["", "45678", "not-a-port 1.0.0", "456789 1.0.0"])("is unknown when the file holds %j", async (content) => {
    files.set("/user-data/freelens-proxy-port", content);

    expect(await runOfVersion("1.0.0").get()).toBeUndefined();
  });

  it("does not fail the start when it cannot be written", async () => {
    writeFile.mockRejectedValue(new Error("EACCES"));

    await expect(runOfVersion("1.0.0").set(45678)).resolves.toBeUndefined();
  });
});
