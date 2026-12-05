/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { BrowserWindow, webFrameMain } from "electron";

export interface FrameProcesses {
  /** The operating system's id of the process a frame runs in */
  osProcessIdOf: (frame: { processId: number; frameId: number }) => number | undefined;
  /** The processes of the main frames of the windows */
  windowProcessIds: () => number[];
  kill: (osProcessId: number) => void;
}

const frameProcessesInjectable = getInjectable({
  id: "frame-recovery-frame-processes",
  instantiate: (): FrameProcesses => ({
    osProcessIdOf: ({ processId, frameId }) => {
      try {
        return webFrameMain.fromId(processId, frameId)?.osProcessId;
      } catch {
        return undefined;
      }
    },
    windowProcessIds: () =>
      BrowserWindow.getAllWindows()
        .filter((window) => !window.isDestroyed())
        .map((window) => window.webContents.mainFrame.osProcessId),
    kill: (osProcessId) => {
      process.kill(osProcessId, "SIGKILL");
    },
  }),
});

export default frameProcessesInjectable;
