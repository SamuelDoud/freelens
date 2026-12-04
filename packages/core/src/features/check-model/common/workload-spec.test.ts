/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { summariseWorkloadSpec } from "./workload-spec";

describe("summariseWorkloadSpec", () => {
  it("keeps replicas, scheduling, images and resources, and leaves out the environment", () => {
    const summary = summariseWorkloadSpec({
      spec: {
        replicas: 4,
        template: {
          spec: {
            nodeSelector: { disktype: "nvme-gen9" },
            containers: [
              {
                name: "app",
                image: "registry.example.com/checkout:1.4.2",
                env: [{ name: "PASSWORD", value: "hunter2" }],
                resources: { limits: { memory: "256Mi" } },
              },
            ],
          },
        },
      },
    });

    expect(JSON.parse(summary ?? "")).toEqual({
      replicas: 4,
      nodeSelector: { disktype: "nvme-gen9" },
      containers: [
        { name: "app", image: "registry.example.com/checkout:1.4.2", resources: { limits: { memory: "256Mi" } } },
      ],
    });
    expect(summariseWorkloadSpec({ spec: { selector: {} } })).toBeUndefined();
  });
});
