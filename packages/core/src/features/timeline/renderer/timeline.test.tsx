/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { DiContextProvider } from "@ogre-tools/injectable-react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { describe, expect, it } from "vitest";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import { NonInjectedTimeline } from "./timeline";

import type { KubeObject } from "@freelensapp/kube-object";

import type { TimelineResult } from "../common/collect";
import type { LoadTimeline } from "./load-timeline.injectable";
import type { TimelineWindowKey } from "./timeline-window.injectable";

const object = {
  kind: "Deployment",
  getId: () => "uid-web",
  getNs: () => "shop",
  getName: () => "web",
} as unknown as KubeObject;

const hour = 3_600_000;

const resultOf = (note: string): TimelineResult => ({
  target: { kind: "Deployment", namespace: "shop", name: "web" },
  window: { since: 0, until: 0 },
  entries: [],
  sources: [{ name: "Events", note }],
});

const spanOf: Record<string, number> = { "1h": hour, "6h": 6 * hour, "24h": 24 * hour, "7d": 7 * 24 * hour };

const renderTimeline = (initial: TimelineWindowKey = "24h") => {
  const requests: { window: string; resolve: (result: TimelineResult) => void; reject: (error: Error) => void }[] = [];
  const load: LoadTimeline = (_target, window) =>
    new Promise((resolve, reject) => {
      const span = window.until - window.since;
      const name = Object.keys(spanOf).find((key) => spanOf[key] === span) ?? String(span);

      requests.push({ window: name, resolve, reject });
    });
  const windowKey = observable.box<TimelineWindowKey>(initial);

  render(
    <DiContextProvider value={getDiForUnitTesting()}>
      <NonInjectedTimeline
        object={object}
        load={load}
        get={async () => undefined as never}
        focus={observable.box(undefined)}
        windowKey={windowKey}
        knownResources={() => []}
        showDetails={() => {}}
      />
    </DiContextProvider>,
  );

  const select = async (key: TimelineWindowKey) => {
    const before = requests.length;

    act(() => runInAction(() => windowKey.set(key)));
    await waitFor(() => expect(requests).toHaveLength(before + 1));
  };
  const answer = (window: string) => requests.find((request) => request.window === window);

  return { requests, select, answer };
};

describe("the timeline", () => {
  const patterns: { name: string; clicks: TimelineWindowKey[]; answers: string[] }[] = [
    { name: "7d then 1h, the slow one last", clicks: ["7d", "1h"], answers: ["1h", "7d"] },
    { name: "7d then 1h, the slow one first", clicks: ["7d", "1h"], answers: ["7d", "1h"] },
    { name: "7d, 6h, 1h, in the order of the clicks", clicks: ["7d", "6h", "1h"], answers: ["24h", "7d", "6h", "1h"] },
    { name: "7d, 6h, 1h, the middle one last", clicks: ["7d", "6h", "1h"], answers: ["1h", "7d", "24h", "6h"] },
    { name: "1h then 7d, the first one last", clicks: ["1h", "7d"], answers: ["7d", "24h", "1h"] },
  ];

  it.each(patterns)("shows the result of the window chosen last: $name", async ({ clicks, answers }) => {
    const { select, answer } = renderTimeline();

    for (const key of clicks) await select(key);

    for (const window of answers) await act(async () => answer(window)?.resolve(resultOf(`window ${window}`)));

    const last = clicks[clicks.length - 1];

    expect(screen.getByTestId("timeline-sources").textContent).toContain(`window ${last}`);

    for (const other of ["1h", "6h", "24h", "7d"].filter((key) => key !== last)) {
      expect(screen.getByTestId("timeline-sources").textContent).not.toContain(`window ${other}`);
    }
  });

  it("does not show the previous window's result while the new window loads", async () => {
    const { select, answer } = renderTimeline();

    await act(async () => answer("24h")?.resolve(resultOf("window 24h")));
    expect(screen.getByTestId("timeline-sources").textContent).toContain("window 24h");

    await select("1h");

    expect(screen.queryByTestId("timeline-sources")).toBeNull();

    await act(async () => answer("1h")?.resolve(resultOf("window 1h")));
    expect(screen.getByTestId("timeline-sources").textContent).toContain("window 1h");
  });

  it("shows the failure of the window chosen last, not the result of an earlier window", async () => {
    const { select, answer } = renderTimeline();

    await select("7d");
    await act(async () => answer("7d")?.resolve(resultOf("window 7d")));
    await select("1h");
    await act(async () => answer("1h")?.reject(new Error("proxy timed out")));

    expect(screen.getByText("proxy timed out")).toBeTruthy();
    expect(screen.queryByTestId("timeline-sources")).toBeNull();
  });

  it("keeps the result of the window chosen last when an earlier one answers after it", async () => {
    const answers: { span: number; resolve: (result: TimelineResult) => void }[] = [];
    const load: LoadTimeline = (_target, window) =>
      new Promise((resolve) => {
        answers.push({ span: window.until - window.since, resolve });
      });
    const windowKey = observable.box<TimelineWindowKey>("24h");

    render(
      <DiContextProvider value={getDiForUnitTesting()}>
        <NonInjectedTimeline
          object={object}
          load={load}
          get={async () => undefined as never}
          focus={observable.box(undefined)}
          windowKey={windowKey}
          knownResources={() => []}
          showDetails={() => {}}
        />
      </DiContextProvider>,
    );

    await waitFor(() => expect(answers).toHaveLength(1));

    act(() => runInAction(() => windowKey.set("7d")));
    await waitFor(() => expect(answers).toHaveLength(2));
    act(() => runInAction(() => windowKey.set("1h")));
    await waitFor(() => expect(answers).toHaveLength(3));

    // The window chosen last answers first, then the slow ones.
    await act(async () => answers.find((answer) => answer.span === hour)?.resolve(resultOf("window 1h")));
    await act(async () => answers.find((answer) => answer.span === 7 * 24 * hour)?.resolve(resultOf("window 7d")));
    await act(async () => answers.find((answer) => answer.span === 24 * hour)?.resolve(resultOf("window 24h")));

    expect(screen.getByTestId("timeline-sources").textContent).toContain("window 1h");
    expect(screen.getByTestId("timeline-sources").textContent).not.toContain("window 7d");
  });
});
