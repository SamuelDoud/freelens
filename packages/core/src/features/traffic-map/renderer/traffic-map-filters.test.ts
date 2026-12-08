/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { TrafficMapFilters } from "./traffic-map-filters";

import type { StoredTrafficMapView } from "./traffic-map-filters";

const setup = (stored: StoredTrafficMapView = { namespaces: [], endpoints: "off" }) => {
  let current = stored;
  const storage = {
    get: () => current,
    merge: (change: Partial<StoredTrafficMapView>) => {
      current = { ...current, ...change };
    },
  };
  const filters = new TrafficMapFilters(storage, () => false);

  filters.offer(["a", "b"], [{ id: "gateway:a/g", label: "a/g" }]);

  return { filters, stored: () => current, again: () => new TrafficMapFilters(storage, () => false) };
};

describe("the traffic map's filters", () => {
  it("shows no endpoints until one of the choices is made, and remembers the choice", () => {
    const { filters, stored, again } = setup();

    expect(filters.mode).toBe("off");
    expect(filters.endpointsPlaceholder()).toBe("No endpoints");

    filters.endpointsModel.onChange([], {
      action: "select-option",
      option: { value: "not-ready", label: "" },
    } as never);
    expect(stored().endpoints).toBe("not-ready");
    expect(again().mode).toBe("not-ready");
    expect(filters.endpointsPlaceholder()).toBe("Not-ready endpoints");

    filters.endpointsModel.onChange([], { action: "clear" } as never);
    expect(filters.mode).toBe("off");
  });

  it("remembers the namespaces, and a Gateway that is not on the map filters nothing", () => {
    const { filters, stored } = setup({ namespaces: ["b"], endpoints: "off" });

    expect(filters.namespaces.selected).toEqual(["b"]);
    expect(filters.namespacePlaceholder()).toBe("Namespace: b");

    filters.showNamespace("a");
    expect(stored().namespaces).toEqual(["a"]);

    filters.gateway.selectSingle("gateway:a/g");
    expect(filters.gatewayFilter).toBe("gateway:a/g");
    expect(filters.gatewayPlaceholder()).toBe("Gateway: a/g");

    filters.offer(["a"], []);
    expect(filters.gatewayFilter).toBe("");
  });
});
