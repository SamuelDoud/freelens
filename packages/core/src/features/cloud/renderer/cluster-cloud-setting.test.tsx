/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { fireEvent, waitFor } from "@testing-library/react";
import { observable } from "mobx";
import { renderFor } from "../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import { ClusterCloudSetting } from "./cluster-cloud-setting";

import type { Cluster } from "../../../common/cluster/cluster";
import type { ClusterCloudStatus } from "../common/state";

const untied: ClusterCloudStatus = {
  clusterId: "c1",
  state: "unavailable",
  cloud: "aws",
  provider: "eks",
  region: "eu-west-1",
  cloudClusterName: "prod",
  message: "No AWS credentials are tied to this cluster.",
  unavailable: { reason: "no-credentials", message: "No AWS credentials are tied to this cluster." },
};

const renderSetting = (profiles: string[]) => {
  const cluster = { id: "c1", preferences: observable.object<Cluster["preferences"]>({}) } as unknown as Cluster;
  const listAwsProfiles = vi.fn(async () => profiles);
  const result = renderFor(getDiForUnitTesting())(
    <ClusterCloudSetting
      cluster={cluster}
      requestStatus={async () => untied}
      retry={async () => untied}
      listAwsProfiles={listAwsProfiles}
    />,
  );

  return { cluster, result, listAwsProfiles };
};

describe("<ClusterCloudSetting/>", () => {
  it("offers the AWS profiles by name, and picks one", async () => {
    const { cluster, result } = renderSetting(["default", "staging", "work"]);
    const picker = await waitFor(() => result.getByTestId("cluster-cloud-aws-profiles"));

    expect(picker).toHaveTextContent("Your AWS profiles:defaultstagingwork");
    expect(result.container.querySelectorAll("#cluster-cloud-aws-profile-list option")).toHaveLength(3);

    fireEvent.click(result.getByText("work"));
    expect(cluster.preferences.cloud).toEqual({ aws: { profile: "work" } });
    expect(result.getByText("work")).toHaveAttribute("aria-pressed", "true");
  });

  it("takes any profile name typed, and shows the region and cluster detection found", async () => {
    const { cluster, result } = renderSetting([]);
    const field = await waitFor(() => result.getByTestId("cluster-cloud-aws-profile"));

    fireEvent.change(field, { target: { value: "elsewhere" } });
    expect(cluster.preferences.cloud).toEqual({ aws: { profile: "elsewhere" } });
    expect(result.queryByTestId("cluster-cloud-aws-profiles")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(result.getByTestId("cluster-cloud-aws-region")).toHaveAttribute("placeholder", "eu-west-1"),
    );
    expect(result.getByTestId("cluster-cloud-aws-cluster")).toHaveAttribute("placeholder", "prod");
  });
});
