/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { layoutLanes } from "./layout";

const box = (id: string) => ({ id, width: 220, height: 54 });

describe("the traffic map's layout", () => {
  it("lays each lane out left to right, in the direction of the traffic", () => {
    const result = layoutLanes({
      id: 7,
      lanes: [
        {
          lane: "gateway",
          nodes: ["class", "gateway", "listener", "route-a", "route-b", "service"].map(box),
          edges: [
            { id: "1", from: "class", to: "gateway" },
            { id: "2", from: "gateway", to: "listener" },
            { id: "3", from: "listener", to: "route-a" },
            { id: "4", from: "listener", to: "route-b" },
            { id: "5", from: "route-a", to: "service" },
            { id: "6", from: "route-b", to: "service" },
            { id: "7", from: "route-b", to: "elsewhere" },
          ],
        },
        { lane: "ingress", nodes: [], edges: [] },
      ],
    });
    const [lane] = result.lanes;
    const x = (id: string) => lane.nodes[id].x;

    expect(result.id).toBe(7);
    expect(result.lanes).toHaveLength(1);
    expect(x("class")).toBeLessThan(x("gateway"));
    expect(x("gateway")).toBeLessThan(x("listener"));
    expect(x("listener")).toBeLessThan(x("route-a"));
    expect(x("route-a")).toBe(x("route-b"));
    expect(x("route-a")).toBeLessThan(x("service"));
    expect(Object.keys(lane.edges).sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(lane.edges["5"].length).toBeGreaterThanOrEqual(2);
    expect(lane.width).toBeGreaterThan(5 * 220);
  });
});
