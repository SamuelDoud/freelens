/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

/** The main process found the frame of a cluster gone: its renderer process crashed or was killed */
export const clusterFrameGoneChannel = getMessageChannel<{ clusterId: string }>("frame-recovery:cluster-frame-gone");

/** The window took the frame of a cluster out: the main process forgets where it was */
export const clusterFrameRemovedChannel = getMessageChannel<{ clusterId: string }>(
  "frame-recovery:cluster-frame-removed",
);

/** The memory the renderer processes take together, and how many there are */
export const rendererMemoryChannel = getRequestChannel<void, { totalBytes: number; processes: number }>(
  "frame-recovery:renderer-memory",
);

/** The main process asks every frame whether it still answers */
export const framePingChannel = getMessageChannel<{ seq: number }>("frame-recovery:ping");

/** A cluster frame answers a ping, which it can only do while its main thread is free */
export const framePongChannel = getMessageChannel<{ clusterId: string; seq: number }>("frame-recovery:pong");

/** The main process tells the window that a cluster frame has not answered since `since`, or that it does again (null) */
export const frameUnresponsiveChannel = getMessageChannel<{ clusterId: string; since: number | null }>(
  "frame-recovery:frame-unresponsive",
);

/** The user asks for a cluster frame that does not answer to be replaced */
export const reloadFrameChannel = getMessageChannel<{ clusterId: string }>("frame-recovery:reload-frame");
