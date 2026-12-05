/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * How to replace a frame that does not answer. Ending its process makes the window replace it, as
 * for a crash; but that is only so when the process holds nothing else, a process that other frames
 * or the window itself share takes them along, and then the whole window is reloaded instead.
 */
export const chooseFrameReload = (
  frameProcessId: number | undefined,
  otherProcessIds: readonly (number | undefined)[],
): "kill-process" | "reload-window" =>
  frameProcessId !== undefined && frameProcessId > 0 && !otherProcessIds.includes(frameProcessId)
    ? "kill-process"
    : "reload-window";
