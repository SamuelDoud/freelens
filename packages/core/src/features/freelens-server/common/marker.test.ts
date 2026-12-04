/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { parseFreelensServerMarker } from "./marker";

describe("parseFreelensServerMarker", () => {
  it("reads the url, the version, the features and the CA bundle", () => {
    expect(
      parseFreelensServerMarker({
        url: "https://192.0.2.10/",
        version: "2.9.0",
        features: "rows, timeline,client-certificates",
        caBundle: "PEM\n",
      }),
    ).toEqual({
      url: "https://192.0.2.10",
      version: "2.9.0",
      features: ["rows", "timeline", "client-certificates"],
      caBundle: "PEM",
    });
  });

  it("refuses a marker without an HTTPS url", () => {
    expect(parseFreelensServerMarker(undefined)).toBeUndefined();
    expect(parseFreelensServerMarker({ version: "1" })).toBeUndefined();
    expect(parseFreelensServerMarker({ url: "http://plain.example" })).toBeUndefined();
    expect(parseFreelensServerMarker({ url: "not a url" })).toBeUndefined();
  });
});
