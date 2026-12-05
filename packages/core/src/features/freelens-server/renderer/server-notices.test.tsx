/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { runInAction } from "mobx";
import { describe, expect, it, vi } from "vitest";
import { Cluster } from "../../../common/cluster/cluster";
import { describeServerStatus } from "./freelens-server-setting";
import { watchServerNotices } from "./server-notices";

import type { FreelensServerStatus } from "../common/marker";

const status = (mode: FreelensServerStatus["mode"], message?: string): FreelensServerStatus => ({
  url: "https://server.example",
  version: "2.9.0",
  features: ["rows"],
  mode,
  message,
});

const setup = () => {
  const cluster = new Cluster({ id: "c1", contextName: "ctx", kubeConfigPath: "/k" });
  const showInfoNotification = vi.fn((_message: unknown, _options?: unknown) => () => {});
  const showErrorNotification = vi.fn((_message: unknown, _options?: unknown) => () => {});
  const stop = watchServerNotices({ cluster, showInfoNotification, showErrorNotification });
  const set = (value: FreelensServerStatus | undefined) => runInAction(() => cluster.freelensServer.set(value));

  return { cluster, showInfoNotification, showErrorNotification, stop, set };
};

describe("the notices of a cluster's Freelens server", () => {
  it("tells about the server once, while the user has not chosen", () => {
    const { cluster, showInfoNotification, set, stop } = setup();

    set(status("legacy"));
    expect(showInfoNotification).toHaveBeenCalledTimes(1);
    expect(cluster.preferences.freelensServerNoticeShown).toBe(true);

    set(status("legacy", "again"));
    expect(showInfoNotification).toHaveBeenCalledTimes(1);
    stop();
  });

  it("says when the cluster falls back to the API server, and when it is back", () => {
    const { cluster, showInfoNotification, showErrorNotification, set, stop } = setup();

    runInAction(() => {
      cluster.preferences.useFreelensServer = true;
    });
    set(status("server"));
    set(status("fallback", "The Freelens server at https://server.example stopped answering: timed out"));
    set(status("fallback", "The Freelens server at https://server.example does not answer: timed out"));

    expect(showErrorNotification).toHaveBeenCalledTimes(1);
    expect(showErrorNotification.mock.calls[0][0]).toContain("stopped answering");
    expect(showErrorNotification.mock.calls[0][0]).toContain("less often while it keeps failing");
    expect(showErrorNotification.mock.calls[0][0]).toContain("terminals and its port forwards were ended");

    set(status("server"));
    expect(showInfoNotification).toHaveBeenCalledTimes(1);
    stop();
  });

  it("closes the notice of the failure once the server answers again", () => {
    const { cluster, showErrorNotification, set, stop } = setup();
    const closeFailure = vi.fn();

    showErrorNotification.mockReturnValueOnce(closeFailure);
    runInAction(() => {
      cluster.preferences.useFreelensServer = true;
    });
    set(status("server"));
    set(status("fallback", "The Freelens server at https://server.example stopped answering: timed out"));
    expect(closeFailure).not.toHaveBeenCalled();

    set(status("server"));
    expect(closeFailure).toHaveBeenCalledTimes(1);
    stop();
  });

  it("describes the status in a sentence", () => {
    expect(describeServerStatus(status("server"), true)).toBe("Connected through the Freelens server.");
    expect(describeServerStatus(status("fallback", "It failed."), true)).toContain("tried again later, less often");
    expect(describeServerStatus(status("fallback", "It failed."), true)).toContain("port forwards were ended");
    expect(describeServerStatus(status("legacy"), false)).toBe("Connected directly.");
  });
});
