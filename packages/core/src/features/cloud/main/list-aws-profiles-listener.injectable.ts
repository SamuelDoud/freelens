/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFile, stat } from "node:fs/promises";
import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import homeDirectoryPathInjectable from "../../../common/os/home-directory-path.injectable";
import shellEnvironmentReadyInjectable from "../../shell-sync/main/shell-environment-ready.injectable";
import { listAwsProfilesChannel } from "../common/state";
import { awsFilePaths, awsProfileNames, maxAwsFileBytes } from "./aws/aws-profiles";

const readSmallText = async (filePath: string) => {
  try {
    return (await stat(filePath)).size <= maxAwsFileBytes ? await readFile(filePath, "utf8") : undefined;
  } catch {
    return undefined;
  }
};

const listAwsProfilesListenerInjectable = getRequestChannelListenerInjectable({
  id: "list-aws-profiles-listener",
  channel: listAwsProfilesChannel,
  getHandler: (di) => {
    const home = di.inject(homeDirectoryPathInjectable);
    const shell = di.inject(shellEnvironmentReadyInjectable);

    return async () => {
      // The login shell may set AWS_CONFIG_FILE; its environment is merged in at start.
      await shell.wait();

      return awsProfileNames(readSmallText, awsFilePaths(process.env, home));
    };
  },
});

export default listAwsProfilesListenerInjectable;
