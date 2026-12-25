/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { when } from "mobx";
import { isFullyLoaded } from "../../../common/k8s-api/is-fully-loaded";
import { describeRef } from "../common/custom/custom-check";
import { customCheckDefinition } from "../common/custom/custom-check-definition";
import { parseCustomChecks } from "../common/custom/parse-custom-checks";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { CheckTestReport } from "../common/describe-check-test";

/** How long a test waits for the lists of the kinds a check reads to load. */
const loadTimeoutMs = 30_000;

export type TestCheck = (text: string) => Promise<CheckTestReport>;

/**
 * Validates the text of a check and runs it over the objects of its kinds in every namespace,
 * loading them first: what the editor shows as you type, and what the AI chat's test_check returns.
 */
const testCheckInjectable = getInjectable({
  id: "test-cluster-check",
  instantiate: (di): TestCheck => {
    const checks = di.inject(clusterCheckFindingsInjectable);

    return async (text) => {
      const parsed = parseCustomChecks(text);
      const definitions = parsed.checks.map((spec) => customCheckDefinition(spec, { type: "local", file: "draft" }));
      const refs = definitions.flatMap((definition) => definition.reads ?? []);
      const unserved = [...new Set(refs.filter((ref) => !checks.storeOf(ref)).map(describeRef))];
      const problems = [
        ...parsed.problems,
        ...unserved.map((kind) => `This cluster does not serve the kind ${kind}: check its name and apiVersion`),
      ];

      if (problems.length) {
        return { problems, checks: definitions, objectCounts: new Map(), findings: [], stats: new Map() };
      }

      const stopRunning = checks.run("background");
      const stopWatching = checks.watchReads(refs);

      try {
        await when(
          () =>
            refs.every((ref) => {
              const store = checks.storeOf(ref);

              return !store || isFullyLoaded(store) || store.failedLoading;
            }),
          { timeout: loadTimeoutMs },
        ).catch(() => {});

        const { findings, stats } = checks.tryChecks(definitions);
        const objectCounts = new Map(
          definitions.map((definition) => [
            definition.id,
            (definition.spec?.resources ?? []).reduce((sum, ref) => sum + (checks.storeOf(ref)?.items.length ?? 0), 0),
          ]),
        );

        return { problems: [], checks: definitions, objectCounts, findings, stats };
      } finally {
        // Kept a little longer, so that the next test of the same draft finds its lists loaded.
        setTimeout(() => {
          stopWatching();
          stopRunning();
        }, 60_000);
      }
    };
  },
});

export default testCheckInjectable;
