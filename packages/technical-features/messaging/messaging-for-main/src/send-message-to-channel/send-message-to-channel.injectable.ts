/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { SendMessageToChannel, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import frameIdsInjectable, { toFrameIdKey } from "./frameIds.injectable";
import getWebContentsInjectable from "./get-web-contents.injectable";

import type { WebContents } from "electron";

import type { FrameId } from "./frameIds.injectable";

const isDestroyed = (webContent: WebContents) => webContent.isDestroyed();
const isCrashed = (webContent: WebContents) => webContent.isCrashed();

// webContent.send() already delivers to the main frame, which registers itself like any other frame
const isMainFrameOf = (webContent: WebContents, { frameId, processId }: FrameId) =>
  webContent.mainFrame.processId === processId && webContent.mainFrame.routingId === frameId;

const sendMessageToChannelInjectable = getInjectable({
  id: "send-message-to-channel",

  instantiate: (di) => {
    const getWebContents = di.inject(getWebContentsInjectable);
    const frameIds = di.inject(frameIdsInjectable);

    // A frame can die between the moment it registered and the next message; Electron then throws from
    // sendToFrame, which must neither reach the caller nor stop delivery to the frames after it
    const sendToFrameOrForget = (webContent: WebContents, frame: FrameId, channelId: string, message: unknown) => {
      try {
        webContent.sendToFrame([frame.processId, frame.frameId], channelId, message);
      } catch (error) {
        frameIds.delete(toFrameIdKey(frame));
        console.warn(
          `Dropped frame ${toFrameIdKey(frame)} that cannot receive messages: ${error instanceof Error ? error.message : error}`,
        );
      }
    };

    return ((channel, message) => {
      getWebContents()
        .filter((webContent) => !isDestroyed(webContent))
        .filter((webContent) => !isCrashed(webContent))
        .flatMap((webContent) => [
          (channelId: string, ...args: any[]) => webContent.send(channelId, ...args),

          ...[...frameIds.values()]
            .filter((frame) => !isMainFrameOf(webContent, frame))
            .map(
              (frame) => (channelId: string, msg: unknown) => sendToFrameOrForget(webContent, frame, channelId, msg),
            ),
        ])
        .forEach((send) => {
          send(channel.id, message);
        });
    }) as SendMessageToChannel;
  },

  injectionToken: sendMessageToChannelInjectionToken,
});

export default sendMessageToChannelInjectable;
