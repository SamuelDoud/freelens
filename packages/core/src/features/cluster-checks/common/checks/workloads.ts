/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isLoaded } from "../finding";
import { conditionOf, namesOf, raw } from "./shared";

import type { CheckDefinition } from "../finding";

const cronMacros = new Set(["@yearly", "@annually", "@monthly", "@weekly", "@daily", "@midnight", "@hourly"]);
const cronField = /^(\*|\?|[0-9A-Za-z]+(-[0-9A-Za-z]+)?)(\/[0-9]+)?(,(\*|[0-9A-Za-z]+(-[0-9A-Za-z]+)?)(\/[0-9]+)?)*$/;

/** Whether a CronJob schedule has the shape Kubernetes accepts: a macro, or five fields, after an optional time zone. */
export const isValidCronSchedule = (schedule: string): boolean => {
  const withoutZone = schedule.trim().replace(/^(CRON_TZ|TZ)=\S+\s+/, "");

  if (cronMacros.has(withoutZone)) {
    return true;
  }

  const fields = withoutZone.split(/\s+/);

  return fields.length === 5 && fields.every((field) => cronField.test(field));
};

export const workloadChecks: CheckDefinition[] = [
  {
    id: "deployment-unavailable",
    title: "Deployment not available",
    severity: "warning",
    remedy:
      "The deployment does not have its minimum of ready replicas, or its rollout is stuck. Look at its pods: they may be failing, unschedulable, or not ready.",
    run: ({ deployments }, finding) =>
      deployments.flatMap((deployment) => {
        if ((raw(deployment).spec?.replicas ?? 1) === 0) {
          return [];
        }

        const progressing = conditionOf(deployment, "Progressing");
        const available = conditionOf(deployment, "Available");

        if (progressing?.status === "False") {
          return [finding(deployment, progressing.message || progressing.reason || "Rollout is stuck")];
        }

        return available?.status === "False" ? [finding(deployment, available.message || "Not available")] : [];
      }),
  },
  {
    id: "statefulset-missing-service",
    title: "StatefulSet without its Service",
    severity: "warning",
    remedy:
      "The StatefulSet names a governing Service that does not exist, so its pods get no stable network names. Create the headless Service.",
    run: (inputs, finding) => {
      const { statefulSets, services } = inputs;

      if (!isLoaded(inputs, "services")) {
        return [];
      }

      const serviceNames = namesOf(services);

      return statefulSets.flatMap((statefulSet) => {
        const serviceName = raw(statefulSet).spec?.serviceName as string | undefined;

        return serviceName && !serviceNames.has(`${statefulSet.metadata.namespace}/${serviceName}`)
          ? [finding(statefulSet, `Service ${serviceName} does not exist`)]
          : [];
      });
    },
  },
  {
    id: "cronjob-invalid-schedule",
    title: "CronJob with an invalid schedule",
    severity: "warning",
    remedy:
      "The schedule is not a cron expression, so the CronJob never runs. Use five fields or a macro such as @hourly.",
    run: ({ cronJobs }, finding) =>
      cronJobs.flatMap((cronJob) => {
        const schedule = raw(cronJob).spec?.schedule as string | undefined;

        return schedule !== undefined && !isValidCronSchedule(schedule)
          ? [finding(cronJob, `Schedule "${schedule}" is not valid`)]
          : [];
      }),
  },
  {
    id: "cronjob-suspended",
    title: "CronJob suspended",
    severity: "info",
    remedy: "The CronJob starts no jobs while it is suspended. Resume it when that is not intended.",
    run: ({ cronJobs }, finding) =>
      cronJobs.flatMap((cronJob) => (raw(cronJob).spec?.suspend === true ? [finding(cronJob, "Suspended")] : [])),
  },
];
