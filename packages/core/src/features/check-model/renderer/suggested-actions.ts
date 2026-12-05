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
import { assessPatch, currentImagesOf, isPatchableKind } from "../common/fix-policy";
import { findingSignature } from "../common/themes";

import type { ChangeVia } from "../../change-records/common/change-record";
import type { ChangeRequest, PatchType } from "../../change-records/renderer/change-pipeline";
import type { ObjectLike } from "../../change-records/renderer/requests";
import type { Finding } from "../../cluster-checks/common/finding";
import type { SuggestedAction } from "../common/analysis";
import type { FixAssessment } from "../common/fix-policy";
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
  /** What the user should look at twice before approving */
  readonly flags: readonly string[];
}

const notPatchable = (name: string) =>
  `Not offered: a suggested fix patches workloads and the objects that size them, not ${name}.`;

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
  const patchable = (objects: ObjectLike[]) => {
    if (action.type !== "patch") {
      return { targets: objects, problems: [] as string[] };
    }

    const refused = objects.filter((object) => !isPatchableKind(object.kind));

    return {
      targets: objects.filter((object) => isPatchableKind(object.kind)),
      problems: refused.slice(0, 3).map((object) => notPatchable(describeTarget(targetOf(object)))),
    };
  };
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
        ? patchable([workload])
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
      ? patchable(objects)
      : { targets: [], problems: ["The theme has no workload to change."] };
  }

  if (theme.source === "event") {
    return { targets: [], problems: ["A fix of each object applies to findings, not to events."] };
  }

  const objects = themeObjects();

  return objects.length ? patchable(objects) : { targets: [], problems: ["The theme's objects are gone."] };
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
  const flags = new Set<string>();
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
        const patch = action.patch ?? {};
        const assessment = isPatchableKind(target.kind)
          ? assessPatch(target.kind, patch, currentImagesOf(target))
          : undefined;

        if (!assessment) {
          problems.push(notPatchable(name));

          return [];
        }

        if (assessment.verdict === "refuse") {
          problems.push(`Not offered: it would change ${assessment.refused.join(", ")} of ${name}.`);

          return [];
        }

        for (const flag of assessment.flags) flags.add(flag);

        const patchType: PatchType = strategicGroups.has(groupOf(target.apiVersion)) ? "strategic" : "merge";

        return [
          label(
            patchChange(target, patch, patchType, {
              action: "patch",
              summary: `Patch ${name}: ${action.summary}`,
            }),
          ),
        ];
      }
    }
  });

  return { requests, skipped: Math.max(0, targets.length - kept.length), problems, flags: [...flags] };
}

/** The record's attribution: the check model as the agent, with its backend and model. */
export const checkModelVia = (provider: string, model: string): ChangeVia => ({
  kind: "agent",
  agent: "Freelens check model",
  provider,
  ...(model ? { model } : {}),
  tool: "suggested-fix",
});

/**
 * What a suggested fix is assessed as before any object is looked at, for the view to say so up
 * front: a patch is judged against the kinds of the objects it would change.
 */
export function assessAction(action: SuggestedAction, theme: Theme): FixAssessment | undefined {
  if (action.type !== "patch") {
    return undefined;
  }

  const named = action.target === "workload" ? [theme.workload?.kind] : theme.examples.map(({ kind }) => kind);
  const kinds = [...new Set(named.filter((kind): kind is string => kind !== undefined && kind !== "Workload"))];
  const assessments = (kinds.length ? kinds : ["Deployment"]).map((kind) => assessPatch(kind, action.patch ?? {}));
  const refused = [...new Set(assessments.flatMap((assessment) => assessment.refused))];
  const flags = [...new Set(assessments.flatMap((assessment) => assessment.flags))];

  return { verdict: refused.length ? "refuse" : flags.length ? "flag" : "ok", refused, flags };
}
