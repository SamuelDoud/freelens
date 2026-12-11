/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import { buildVersionInitializable } from "../../vars/build-version/common/token";
import { composeReportChannel, getCrashOfferChannel, sendReportChannel } from "../common/channels";
import { BugReportComposer } from "./bug-report-composer";
import openBugReportComposerInjectable from "./open-bug-report-composer.injectable";

import type { ComposeOptions } from "../common/report";

const setup = (sendResult: unknown = { ok: true, reference: "R-7K3QX2" }) => {
  const di = getDiForUnitTesting();
  let composed = 0;
  const request = vi.fn(async (channel: { id: string }, options: unknown) => {
    if (channel.id === composeReportChannel.id) {
      composed++;

      return {
        id: `body-${composed}`,
        text: JSON.stringify({ description: (options as ComposeOptions).description }),
        bytes: 42,
        counts: { secrets: 1, identifiers: 3, truncatedLines: 0 },
        endpoint: "https://freelens.doud.sh/bug-reports/api",
      };
    }
    if (channel.id === sendReportChannel.id) {
      return sendResult;
    }
    if (channel.id === getCrashOfferChannel.id) {
      return { id: "c1", title: "A cluster view stopped" };
    }

    throw new Error(`unexpected ${channel.id}`);
  });

  di.override(requestFromChannelInjectionToken, () => request as never);
  di.override(buildVersionInitializable.stateToken, () => "2.11.0");

  const rendered = renderFor(di)(<BugReportComposer />);
  const open = (crashId?: string) => act(() => di.inject(openBugReportComposerInjectable)(crashId));

  return { request, open, ...rendered };
};

describe("the bug report composer", () => {
  it("previews exactly what main composed, and sends that body by its id", async () => {
    const { request, open, getByTestId, findByTestId } = setup();

    open();
    fireEvent.change(await findByTestId("bug-report-description"), { target: { value: "It broke" } });

    await waitFor(() => expect(getByTestId("bug-report-preview").textContent).toBe('{"description":"It broke"}'));
    expect(getByTestId("bug-report-redaction").textContent).toBe("Hidden: 1 secret, 3 names");

    const lastComposed = request.mock.calls.filter(([channel]) => channel.id === composeReportChannel.id).length;

    fireEvent.click(getByTestId("bug-report-send"));

    expect((await findByTestId("bug-report-reference")).textContent).toBe("R-7K3QX2");
    expect(request).toHaveBeenCalledWith(sendReportChannel, { id: `body-${lastComposed}` });
  });

  it("does not send a bug without a description", async () => {
    const { open, findByTestId, getByTestId } = setup();

    open();
    await findByTestId("bug-report-size");
    expect(getByTestId("bug-report-send").hasAttribute("disabled")).toBe(true);
  });

  it("attaches a crash, which needs no description", async () => {
    const { request, open, findByText, findByTestId, getByTestId } = setup();

    open("c1");
    await findByText("Attach the crash: A cluster view stopped");
    await findByTestId("bug-report-size");
    expect(getByTestId("bug-report-send").hasAttribute("disabled")).toBe(false);
    expect(request).toHaveBeenCalledWith(
      composeReportChannel,
      expect.objectContaining({ crashId: "c1", includeCrash: true }),
    );
  });

  it("says why a report was not sent, and offers the web form", async () => {
    const { open, findByTestId, getByTestId } = setup({ ok: false, error: "Too many reports from this address." });

    open();
    fireEvent.change(await findByTestId("bug-report-description"), { target: { value: "x" } });
    await waitFor(() => expect(getByTestId("bug-report-send").hasAttribute("disabled")).toBe(false));
    fireEvent.click(getByTestId("bug-report-send"));

    const error = await findByTestId("bug-report-error");

    expect(error.textContent).toContain("Not sent: Too many reports from this address.");
    expect(error.querySelector("a")?.getAttribute("href")).toBe(
      "https://freelens.doud.sh/bug-reports?description=x&version=2.11.0",
    );
  });
});
