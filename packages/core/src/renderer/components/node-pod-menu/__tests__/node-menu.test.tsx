/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { fireEvent, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import drainNodeInjectable from "../../../../features/change-records/renderer/drain-node.injectable";
import runChangeInjectable from "../../../../features/change-records/renderer/run-change.injectable";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import createTerminalTabInjectable from "../../dock/terminal/create-terminal-tab.injectable";
import hideDetailsInjectable from "../../kube-detail-params/hide-details.injectable";
import { type DiRender, renderFor } from "../../test-utils/renderFor";
import { NodeMenu } from "../node-menu";

import type { DiContainer } from "@ogre-tools/injectable";
import type { Mock } from "vitest";

vi.mock("../../menu", () => ({
  __esModule: true,
  MenuItem: ({ onClick, children }: { onClick: () => void; children?: React.ReactNode }) => (
    <div data-testid="menu-item-testid" onClick={onClick}>
      {children}
    </div>
  ),
}));

describe("pod-node-menu", () => {
  let di: DiContainer;
  let render: DiRender;
  let createTerminalTabMock: Mock;
  let runChangeMock: Mock;
  let drainNodeMock: Mock;
  let hideDetailsMock: Mock;

  beforeEach(() => {
    di = getDiForUnitTesting();

    createTerminalTabMock = vi.fn();
    runChangeMock = vi.fn(async () => ({ outcome: { result: "succeeded" } }));
    drainNodeMock = vi.fn(async () => ({ outcome: { result: "succeeded" } }));
    hideDetailsMock = vi.fn();

    di.override(createTerminalTabInjectable, () => createTerminalTabMock);
    di.override(runChangeInjectable, () => runChangeMock);
    di.override(drainNodeInjectable, () => drainNodeMock);
    di.override(hideDetailsInjectable, () => hideDetailsMock);

    render = renderFor(di);
  });

  it("given null object should render null component", () => {
    // WHEN
    const { container } = render(<NodeMenu object={null as never} toolbar={false} />);

    // THEN
    expect(container.firstChild).toBeNull();
  });

  it("given object without metadata should render null component", () => {
    // WHEN
    const { container } = render(<NodeMenu object={{}} toolbar={false} />);

    // THEN
    expect(container.firstChild).toBeNull();
  });

  it("given non well formed object should render null component", () => {
    // GIVEN
    const object = {
      metadata: {},
    };

    // WHEN
    const { container } = render(<NodeMenu object={object} toolbar={false} />);

    // THEN
    expect(container.firstChild).toBeNull();
  });

  it("given unschedulable node should render cordon menu", () => {
    // GIVEN
    const nodeName = "nodeName";
    const object = {
      metadata: {
        name: nodeName,
        selfLink: "selfLink",
      },
      spec: {
        unschedulable: false,
      },
    };

    // WHEN
    expect(() => {
      render(<NodeMenu object={object} toolbar={false} />);
    }).not.toThrow();

    // THEN
    const menuItem = screen.getAllByTestId("menu-item-testid");

    expect(menuItem[0].querySelectorAll("span")[1]).toHaveTextContent("Shell");
    expect(menuItem[1].querySelectorAll("span")[1]).toHaveTextContent("Cordon");
    expect(menuItem[2].querySelectorAll("span")[1]).toHaveTextContent("Drain");
  });

  it("given schedulable node should render uncordon menu", () => {
    // GIVEN
    const nodeName = "nodeName";
    const object = {
      metadata: {
        name: nodeName,
        selfLink: "selfLink",
      },
      spec: {
        unschedulable: true,
      },
    };

    // WHEN
    expect(() => {
      render(<NodeMenu object={object} toolbar={false} />);
    }).not.toThrow();

    // THEN
    const menuItem = screen.getAllByTestId("menu-item-testid");

    expect(menuItem[0].querySelectorAll("span")[1]).toHaveTextContent("Shell");
    expect(menuItem[1].querySelectorAll("span")[1]).toHaveTextContent("Uncordon");
    expect(menuItem[2].querySelectorAll("span")[1]).toHaveTextContent("Drain");
  });

  it("click on Shell menu should execute createTerminalTabMock", () => {
    // GIVEN
    const nodeName = "nodeName";
    const object = {
      metadata: {
        name: nodeName,
        selfLink: "selfLink",
      },
      spec: {
        unschedulable: false,
      },
    };

    // WHEN
    expect(() => {
      render(<NodeMenu object={object} toolbar={false} />);
    }).not.toThrow();

    // THEN
    const menuItem = screen.getAllByTestId("menu-item-testid");

    fireEvent.click(menuItem[0]);
    expect(createTerminalTabMock).toHaveBeenCalledWith({
      title: `Node: ${nodeName}`,
      node: nodeName,
    });
    expect(hideDetailsMock).toHaveBeenCalledTimes(1);
  });

  it("click on Cordon menu cordons the node through the change pipeline", async () => {
    // GIVEN
    const nodeName = "nodeName";
    const object = {
      metadata: {
        name: nodeName,
        selfLink: "selfLink",
      },
      spec: {
        unschedulable: false,
      },
    };

    // WHEN
    expect(() => {
      render(<NodeMenu object={object} toolbar={false} />);
    }).not.toThrow();

    // THEN
    const menuItem = screen.getAllByTestId("menu-item-testid");

    expect(menuItem[1].querySelectorAll("span")[1]).toHaveTextContent("Cordon");
    fireEvent.click(menuItem[1]);
    await waitFor(() => {
      expect(runChangeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "cordon",
          writes: [expect.objectContaining({ method: "PATCH", body: { spec: { unschedulable: true } } })],
        }),
      );
    });

    expect(hideDetailsMock).toHaveBeenCalledTimes(1);
  });

  it("click on Uncordon menu uncordons the node through the change pipeline", async () => {
    // GIVEN
    const nodeName = "nodeName";
    const object = {
      metadata: {
        name: nodeName,
        selfLink: "selfLink",
      },
      spec: {
        unschedulable: true,
      },
    };

    // WHEN
    expect(() => {
      render(<NodeMenu object={object} toolbar={false} />);
    }).not.toThrow();

    // THEN
    const menuItem = screen.getAllByTestId("menu-item-testid");

    expect(menuItem[1].querySelectorAll("span")[1]).toHaveTextContent("Uncordon");
    fireEvent.click(menuItem[1]);
    await waitFor(() => {
      expect(runChangeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "uncordon",
          writes: [expect.objectContaining({ method: "PATCH", body: { spec: { unschedulable: false } } })],
        }),
      );
    });

    expect(hideDetailsMock).toHaveBeenCalledTimes(1);
  });

  it("click on Drain menu drains the node through the change pipeline", async () => {
    // GIVEN
    const nodeName = "nodeName";
    const object = {
      metadata: {
        name: nodeName,
        selfLink: "selfLink",
      },
      spec: {
        unschedulable: false,
      },
    };

    // WHEN
    expect(() => {
      render(<NodeMenu object={object} toolbar={false} />);
    }).not.toThrow();

    // THEN
    const menuItem = screen.getAllByTestId("menu-item-testid");

    expect(menuItem[2].querySelectorAll("span")[1]).toHaveTextContent("Drain");
    fireEvent.click(menuItem[2]);

    await waitFor(() => {
      expect(drainNodeMock).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: expect.objectContaining({ name: nodeName }) }),
        expect.objectContaining({ labelOk: "Drain Node" }),
      );
    });

    expect(hideDetailsMock).toHaveBeenCalledTimes(1);
  });
});
