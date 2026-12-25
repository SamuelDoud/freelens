/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { load } from "js-yaml";
import { PathSegmentError, pathSegment } from "../../ai-chat/renderer/resources";
import { ChangeNotMadeError } from "../common/change-not-made-error";
import { describeTarget } from "../common/change-record";
import { KubeRequestError } from "./kube-access";

import type { KubeApiResource } from "../../../common/rbac";
import type { ChangeAction, ChangeOutcome, ChangeTarget } from "../common/change-record";
import type { MainApiWrite } from "../common/main-write-router";
import type { ChangeRequest } from "./change-pipeline";
import type { RawObject } from "./kube-access";

/** The path of an applied object; none when its name or namespace cannot be a path segment, as in "..". */
function safeObjectPath(group: string, version: string, resource: KubeApiResource, target: ChangeTarget) {
  try {
    return `${group ? `/apis/${group}` : "/api"}/${version}${
      resource.namespaced ? `/namespaces/${pathSegment(target.namespace ?? "default", "namespace")}` : ""
    }/${resource.apiName}/${pathSegment(target.name)}`;
  } catch (error) {
    if (error instanceof PathSegmentError) return undefined;

    throw error;
  }
}

export interface MainChange {
  readonly request: ChangeRequest;
  /** What the caller gets back when the change was not made, in the shape it expects. */
  readonly notMade: (message: string, result: ChangeOutcome["result"]) => unknown;
  /** The answer of the main process to the change itself, for the caller. */
  readonly answer: () => unknown;
}

const helmTarget = (namespace: string, name: string): ChangeTarget => ({
  apiVersion: "helm.sh/v3",
  kind: "HelmRelease",
  namespace,
  name,
});

/** The JSON of a kubectl apply's output, or an error the dry run classifies. */
const parseApplied = (answer: unknown): RawObject => {
  const result = answer as { callWasSuccessful?: boolean; response?: string; error?: string };

  if (!result?.callWasSuccessful) {
    throw new KubeRequestError(String(result?.error ?? "kubectl apply failed"), 400);
  }

  try {
    return JSON.parse(result.response ?? "{}");
  } catch {
    return {};
  }
};

/**
 * The change of a write the frame asks the main process for: a helm install, upgrade, rollback or
 * uninstall, or a kubectl apply of the create dock. Helm has no dry run here; kubectl apply's is
 * its server-side one.
 */
export const changeOfMainWrite = (
  write: MainApiWrite,
  knownResources: readonly KubeApiResource[],
): MainChange | undefined => {
  let answer: unknown;
  const perform = async (dryRun: boolean) => {
    const result = await write.send(dryRun ? { dryRun: "All" } : undefined);

    if (!dryRun) {
      answer = result;
    }

    return result;
  };
  const path = write.path.split("?")[0];
  const helm = /^\/v2\/releases(?:\/([^/]+)\/([^/]+)(\/rollback)?)?$/.exec(path);

  if (path === "/stack" && write.method === "post" && typeof write.data === "string") {
    let object: RawObject;

    try {
      object = load(write.data) as RawObject;
    } catch {
      return undefined;
    }

    const target: ChangeTarget = {
      apiVersion: String(object?.apiVersion ?? ""),
      kind: String(object?.kind ?? ""),
      ...(object?.metadata?.namespace ? { namespace: object.metadata.namespace } : {}),
      name: String(object?.metadata?.name ?? object?.metadata?.generateName ?? ""),
    };
    const [group, version] = target.apiVersion.includes("/") ? target.apiVersion.split("/") : ["", target.apiVersion];
    const resource = knownResources.find((known) => known.kind === target.kind && known.group === group);
    const objectPath = resource && target.name ? safeObjectPath(group, version, resource, target) : undefined;

    return {
      request: {
        action: "apply",
        target,
        ...(objectPath ? { objectPath } : {}),
        summary: `Apply ${describeTarget(target)}`,
        noPrecondition: true,
        writes: [
          { method: "CUSTOM", supportsDryRun: true, perform: async (dryRun) => parseApplied(await perform(dryRun)) },
        ],
      },
      notMade: (message) => ({ callWasSuccessful: false, error: message }),
      answer: () => answer,
    };
  }

  if (!helm) {
    return undefined;
  }

  const data = (write.data ?? {}) as RawObject;
  const [, namespaceInPath, nameInPath, rollback] = helm;
  let action: ChangeAction;
  let target: ChangeTarget;
  let summary: string;

  if (!namespaceInPath && write.method === "post") {
    const chart = String(data.chart ?? "");

    action = "helm-install";
    target = helmTarget(String(data.namespace ?? "default"), String(data.name || chart.split("/").pop() || "release"));
    summary = `Install the Helm chart ${chart}${data.version ? ` ${data.version}` : ""} as ${describeTarget(target)}`;
  } else if (namespaceInPath && rollback && write.method === "put") {
    action = "helm-rollback";
    target = helmTarget(decodeURIComponent(namespaceInPath), decodeURIComponent(nameInPath));
    summary = `Roll back ${describeTarget(target)} to revision ${data.revision}`;
  } else if (namespaceInPath && write.method === "put") {
    action = "helm-upgrade";
    target = helmTarget(decodeURIComponent(namespaceInPath), decodeURIComponent(nameInPath));
    summary = `Upgrade ${describeTarget(target)} to ${data.chart ?? "its chart"}${data.version ? ` ${data.version}` : ""}`;
  } else if (namespaceInPath && write.method === "del") {
    action = "helm-uninstall";
    target = helmTarget(decodeURIComponent(namespaceInPath), decodeURIComponent(nameInPath));
    summary = `Uninstall ${describeTarget(target)}`;
  } else {
    return undefined;
  }

  return {
    request: {
      action,
      target,
      summary,
      writes: [
        {
          method: "CUSTOM",
          supportsDryRun: false,
          perform: async () => {
            await perform(false);

            return undefined;
          },
        },
      ],
    },
    notMade: (message, result) => {
      throw new ChangeNotMadeError(message, result);
    },
    answer: () => answer,
  };
};
