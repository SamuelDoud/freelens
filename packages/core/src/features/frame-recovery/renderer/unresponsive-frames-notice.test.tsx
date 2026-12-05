/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { act, fireEvent } from "@testing-library/react";
import { runInAction } from "mobx";
import { describe, expect, it, vi } from "vitest";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { reloadFrameChannel } from "../common/channels";
import frameUnresponsiveListenerInjectable from "./frame-unresponsive-listener.injectable";
import unresponsiveFramesInjectable from "./unresponsive-frames.injectable";
import { UnresponsiveFramesNotice } from "./unresponsive-frames-notice";

const change = (what: () => void) => act(() => runInAction(what));

const setup = () => {
  const di = getDiForUnitTesting();
  const send = vi.fn();

  di.override(sendMessageToChannelInjectionToken, () => send as never);
  di.override(currentlyInClusterFrameInjectable, () => false);

  const rendered = renderFor(di)(<UnresponsiveFramesNotice clusterIds={["a"]} />);

  return { di, send, ...rendered };
};

describe("the notice of a cluster view that does not respond", () => {
  it("shows once the main process says the view stopped answering, and goes when it answers again", () => {
    const { di, queryByTestId } = setup();
    const handler = di.inject(frameUnresponsiveListenerInjectable).handler;

    expect(queryByTestId("unresponsive-frames-notice")).toBeNull();

    change(() => handler({ clusterId: "a", since: 1 }));
    expect(queryByTestId("unresponsive-frames-notice")).not.toBeNull();

    change(() => handler({ clusterId: "a", since: null }));
    expect(queryByTestId("unresponsive-frames-notice")).toBeNull();
  });

  it("asks the main process to reload the view, and only when clicked", () => {
    const { di, send, getByTestId } = setup();

    change(() => di.inject(unresponsiveFramesInjectable).since.set("a", 1));
    expect(send).not.toHaveBeenCalled();

    fireEvent.click(getByTestId("unresponsive-reload-a"));

    expect(send).toHaveBeenCalledWith(reloadFrameChannel, { clusterId: "a" });
  });

  it("keeps waiting: the notice closes and does not come back until the view has answered once more", () => {
    const { di, queryByTestId, getByTestId } = setup();
    const handler = di.inject(frameUnresponsiveListenerInjectable).handler;

    change(() => handler({ clusterId: "a", since: 1 }));
    fireEvent.click(getByTestId("unresponsive-wait-a"));
    expect(queryByTestId("unresponsive-frames-notice")).toBeNull();

    change(() => handler({ clusterId: "a", since: null }));
    change(() => handler({ clusterId: "a", since: 2 }));
    expect(queryByTestId("unresponsive-frames-notice")).not.toBeNull();
  });
});
