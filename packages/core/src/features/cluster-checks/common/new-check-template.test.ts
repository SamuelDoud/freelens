/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecksDetailed } from "./all-checks";
import { customCheckDefinition } from "./custom/custom-check-definition";
import { parseCustomChecks } from "./custom/parse-custom-checks";
import { newCheckTemplate } from "./new-check-template";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs } from "./finding";

describe("the template of a new check", () => {
  it("is a valid check that finds only containers restarted more than ten times", () => {
    const parsed = parseCustomChecks(newCheckTemplate);

    expect(parsed.problems).toEqual([]);

    const pod = (name: string, restarts: number[]) =>
      ({
        kind: "Pod",
        selfLink: `/p/${name}`,
        metadata: { name, namespace: "default", uid: name },
        status: { containerStatuses: restarts.map((restartCount, index) => ({ name: `c${index}`, restartCount })) },
      }) as unknown as KubeObject;
    const objects = [
      pod("calm", [0, 3]),
      pod("flapping", [2, 42]),
      { ...pod("new", []), status: undefined } as unknown as KubeObject,
    ];
    const { findings, stats } = runChecksDetailed(
      { objectsOf: () => objects, now: 0 } as unknown as CheckInputs,
      parsed.checks.map((spec) => customCheckDefinition(spec, { type: "local", file: "new.yaml" })),
    );

    expect(findings.map((finding) => `${finding.name}: ${finding.message}`)).toEqual([
      "flapping: Container c1 restarted 42 times",
    ]);
    expect([...stats.values()][0].errorCount).toBe(0);
  });
});
