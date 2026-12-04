/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { when } from "mobx";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import apiKubeInjectable from "../../../renderer/k8s/api-kube.injectable";
import clusterCheckFindingsInjectable from "../../cluster-checks/renderer/findings.injectable";
import { ClusterSurvey, metadataOnlyAccept } from "./cluster-survey";
import reportClusterFingerprintInjectable from "./report-cluster-fingerprint.injectable";

/** The survey of this frame's cluster, for the survey_cluster tool. */
const clusterSurveyInjectable = getInjectable({
  id: "skills-cluster-survey",
  instantiate: (di) => {
    const apiKube = di.inject(apiKubeInjectable);
    const hostedCluster = di.inject(hostedClusterInjectable);
    const checks = di.inject(clusterCheckFindingsInjectable);
    const survey = new ClusterSurvey({
      get: (path, query, metadataOnly) =>
        apiKube.get(path, { query }, metadataOnly ? { headers: { Accept: metadataOnlyAccept } } : {}),
      knownResources: () => hostedCluster?.knownResources ?? [],
      findings: async () => {
        // The checks run in the background unless the user turned that off; then they run for this.
        const stop = checks.run("background");

        try {
          await when(() => checks.isLoaded.get(), { timeout: 30_000 }).catch(() => {});

          const byId = checks.checkById.get();

          return checks.findings.get().map((finding) => ({
            checkId: finding.checkId,
            title: byId.get(finding.checkId)?.title ?? finding.checkId,
            severity: finding.severity,
            namespace: finding.namespace,
          }));
        } finally {
          setTimeout(stop, 60_000);
        }
      },
    });

    return async () => {
      const text = await survey.run(hostedCluster?.name.get() ?? "this cluster");

      // A skill written from this survey takes the cluster's shape now as its baseline.
      di.inject(reportClusterFingerprintInjectable).report();

      return text;
    };
  },
});

export default clusterSurveyInjectable;
