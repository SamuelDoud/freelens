/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { observable } from "mobx";
import navigateToEntitySettingsInjectable from "../../../common/front-end-routing/routes/entity-settings/navigate-to-entity-settings.injectable";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { renderFor } from "../test-utils/renderFor";
import { NamespacesForbiddenNotice } from "./namespaces-forbidden-notice";

import type { Mock } from "vitest";

import type { Cluster } from "../../../common/cluster/cluster";
import type { NavigateToEntitySettings } from "../../../common/front-end-routing/routes/entity-settings/navigate-to-entity-settings.injectable";
import type { DiRender } from "../test-utils/renderFor";

describe("NamespacesForbiddenNotice", () => {
  let render: DiRender;
  let navigate: Mock<NavigateToEntitySettings>;
  let cluster: {
    id: string;
    namespaceListForbidden: ReturnType<typeof observable.box<boolean>>;
    allowedNamespaces: string[];
    accessibleNamespaces: string[];
  };

  beforeEach(() => {
    const di = getDiForUnitTesting();

    navigate = vi.fn<NavigateToEntitySettings>();
    cluster = {
      id: "some-cluster",
      namespaceListForbidden: observable.box(true),
      allowedNamespaces: observable.array<string>([]) as unknown as string[],
      accessibleNamespaces: observable.array<string>([]) as unknown as string[],
    };
    di.override(hostedClusterInjectable, () => cluster as unknown as Cluster);
    di.override(navigateToEntitySettingsInjectable, () => navigate);
    render = renderFor(di);
  });

  it("says that namespaces may not be listed, and offers the settings where they are named", async () => {
    render(<NamespacesForbiddenNotice />);

    expect(screen.getByTestId("namespaces-forbidden-notice")).toHaveTextContent(
      "You may not list namespaces in this cluster",
    );

    await userEvent.click(screen.getByTestId("namespaces-forbidden-notice-button"));

    expect(navigate).toHaveBeenCalledWith("some-cluster", "namespaces");
  });

  it("says nothing once namespaces are known", () => {
    cluster.allowedNamespaces.push("default");
    render(<NamespacesForbiddenNotice />);

    expect(screen.queryByTestId("namespaces-forbidden-notice")).not.toBeInTheDocument();
  });

  it("says nothing when the cluster did not refuse", () => {
    cluster.namespaceListForbidden.set(false);
    render(<NamespacesForbiddenNotice />);

    expect(screen.queryByTestId("namespaces-forbidden-notice")).not.toBeInTheDocument();
  });
});
