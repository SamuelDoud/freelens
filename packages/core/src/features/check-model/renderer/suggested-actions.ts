/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeTarget } from "../../change-records/common/change-record";
import {
  deleteChange,
  patchChange,
  restartChange,
  scaleChange,
  targetOf,
} from "../../change-records/renderer/requests";
import { findingSignature } from "../common/themes";

import type { ChangeVia } from "../../change-records/common/change-record";
import type { ChangeRequest, PatchType } from "../../change-records/renderer/change-pipeline";
import type { ObjectLike } from "../../change-records/renderer/requests";
import type { Finding } from "../../cluster-checks/common/finding";
import type { SuggestedAction } from "../common/analysis";
import type { TemplateMemo, Theme } from "../common/themes";

/** The most objects one suggested fix changes: past that, the user is better served by a GitOps change. */
export const maxActionTargets = 50;

const scalable = new Set(["Deployment", "StatefulSet", "ReplicaSet"]);
const restartable = new Set(["Deployment", "StatefulSet", "DaemonSet"]);
const workloadKinds = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"] as const;

/** The groups whose kinds take a strategic merge patch: the built-in ones. */
const strategicGroups = new Set(["", "apps", "batch", "policy", "autoscaling", "networking.k8s.io"]);

const groupOf = (apiVersion: string) => (apiVersion.includes("/") ? apiVersion.split("/")[0] : "");

/** The apiVersion of an object, from its path: "/apis/apps/v1/…" is apps/v1, "/api/v1/…" is v1. */
export const apiVersionOfPath = (path: string) => {
  const core = /^\/api\/(v\d[^/]*)\//.exec(path);

  if (core) {
    return core[1];
  }

  const grouped = /^\/apis\/([^/]+)\/([^/]+)\//.exec(path);

  return grouped ? `${grouped[1]}/${grouped[2]}` : undefined;
};

/** Looks objects up in what the cluster frame holds. */
export interface ObjectLookup {
  /** A workload of a kind in a namespace; any of the workload kinds for "Workload". */
  workload: (kind: string, namespace: string | undefined, name: string) => ObjectLike | undefined;
}

export interface ActionPlan {
  readonly requests: readonly ChangeRequest[];
  /** The objects the fix would change but does not, past the limit */
  readonly skipped: number;
  /** Why the fix cannot be made as it is */
  readonly problems: readonly string[];
}

const findingObject = (finding: Finding): ObjectLike | undefined => {
  const apiVersion = apiVersionOfPath(finding.selfLink);

  return apiVersion
    ? {
        kind: finding.kind,
        apiVersion,
        metadata: {
          name: finding.name,
          ...(finding.namespace ? { namespace: finding.namespace } : {}),
          uid: finding.uid,
        },
        selfLink: finding.selfLink,
      }
    : undefined;
};

/** The objects a fix changes: the theme's workload, or each object of the theme that is still found. */
export function actionTargets(
  theme: Theme,
  action: SuggestedAction,
  findings: readonly Finding[],
  lookup: ObjectLookup,
  memo: TemplateMemo,
): { targets: ObjectLike[]; problems: string[] } {
  const themeObjects = () => {
    const seen = new Set<string>();
    const objects: ObjectLike[] = [];

    for (const finding of findings) {
      if (!seen.has(finding.uid) && findingSignature(finding, memo) === theme.signature) {
        const object = findingObject(finding);

        seen.add(finding.uid);

        if (object) objects.push(object);
      }
    }

    return objects;
  };

  if (action.target === "workload") {
    if (theme.workload) {
      const workload = lookup.workload(theme.workload.kind, theme.namespace, theme.workload.name);

      return workload
        ? { targets: [workload], problems: [] }
        : {
            targets: [],
            problems: [
              `The workload ${theme.workload.kind} ${theme.namespace ?? ""}/${theme.workload.name} was not found.`,
            ],
          };
    }

    // A theme of findings about workloads themselves: each of them is the workload.
    const objects = theme.source === "finding" ? themeObjects() : [];

    return objects.length && objects.every((object) => (workloadKinds as readonly string[]).includes(object.kind))
      ? { targets: objects, problems: [] }
      : { targets: [], problems: ["The theme has no workload to change."] };
  }

  if (theme.source === "event") {
    return { targets: [], problems: ["A fix of each object applies to findings, not to events."] };
  }

  const objects = themeObjects();

  return objects.length
    ? { targets: objects, problems: [] }
    : { targets: [], problems: ["The theme's objects are gone."] };
}

/**
 * A suggested fix as change requests, one per object, each made through the change pipeline:
 * lock check, dry run, conflict check and a record that names the check model and its model.
 */
export function planAction(
  action: SuggestedAction,
  targets: readonly ObjectLike[],
  via: ChangeVia,
  now: number,
): ActionPlan {
  const problems: string[] = [];
  const kept = targets.slice(0, maxActionTargets);
  const label = (request: ChangeRequest): ChangeRequest => ({
    ...request,
    summary: `${request.summary} (suggested fix)`,
    via,
  });
  const requests = kept.flatMap((target): ChangeRequest[] => {
    const name = describeTarget(targetOf(target));

    switch (action.type) {
      case "scale":
        if (!scalable.has(target.kind)) {
          problems.push(`${name} cannot be scaled.`);

          return [];
        }

        return [label(scaleChange(target, action.replicas ?? 1))];
      case "restart":
        if (!restartable.has(target.kind)) {
          problems.push(`${name} cannot be restarted.`);

          return [];
        }

        return [label(restartChange(target, now))];
      case "delete":
        if (target.kind !== "Pod") {
          problems.push(`${name} is not a Pod: a suggested fix deletes Pods only.`);

          return [];
        }

        return [label(deleteChange(target, { summary: `Delete ${name}, for its controller to recreate it` }))];
      case "patch": {
        const patchType: PatchType = strategicGroups.has(groupOf(target.apiVersion)) ? "strategic" : "merge";

        return [
          label(
            patchChange(target, action.patch ?? {}, patchType, {
              action: "patch",
              summary: `Patch ${name}: ${action.summary}`,
            }),
          ),
        ];
      }
    }
  });

  return { requests, skipped: Math.max(0, targets.length - kept.length), problems };
}

/** The record's attribution: the check model as the agent, with its backend and model. */
export const checkModelVia = (provider: string, model: string): ChangeVia => ({
  kind: "agent",
  agent: "Freelens check model",
  provider,
  ...(model ? { model } : {}),
  tool: "suggested-fix",
});
