/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { maxTargetsKept, metadataTtlMs } from "./aws-elb";

import type { CloudIdentity } from "../../cloud/common/identity";
import type { GcpClusterAccess } from "../../cloud/main/gcp/gcp-access";
import type { CloudLbRef, CloudTarget, CloudTargetGroup, CloudTargetState } from "../common/cloud";
import type { CallBudget, CallLimiter } from "./budget";

export interface GcpRead {
  readonly groups: CloudTargetGroup[];
  readonly notes: string[];
}

/** A backend service's groups seldom change: they are kept between reads of one cluster. */
export interface GcpMemory {
  readonly backendGroups: Map<string, { readonly groups: readonly string[]; readonly at: number }>;
}

export interface GcpReadOptions {
  readonly access: GcpClusterAccess;
  readonly identity: CloudIdentity;
  readonly budget: CallBudget;
  readonly limiter: CallLimiter;
  readonly memory: GcpMemory;
  readonly now: () => number;
}

class OverBudget extends Error {}

const isNotFound = (error: unknown) => (error as { status?: number })?.status === 404;

/** A group or a service that is gone is a note; anything else stops the read. */
const notFoundAsNote = async (read: GcpRead, what: string, work: () => Promise<void>) => {
  try {
    await work();
  } catch (error) {
    if (!isNotFound(error)) throw error;

    read.notes.push(`${what} was not found in the cluster's project.`);
  }
};

const compute = "https://compute.googleapis.com/compute/v1";
const resourceName = /^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/;

const healthState = (state: string | undefined): CloudTargetState => {
  switch (state) {
    case "HEALTHY":
      return "healthy";
    case "UNHEALTHY":
    case "TIMEOUT":
      return "unhealthy";
    case "DRAINING":
      return "draining";
    default:
      return "unknown";
  }
};

/** The region of a location: a zone's region, or the region itself. */
export const regionOf = (location: string) => (/-[a-z]$/.test(location) ? location.replace(/-[a-z]$/, "") : location);

const lastSegment = (url: string | undefined) => (url ?? "").split("/").pop() ?? "";

/** A group URL of the cluster's own project: `…/projects/<p>/zones/<z>/networkEndpointGroups/<n>`. */
const groupOfProject = (url: string, project: string) => {
  const match =
    /\/projects\/([^/]+)\/(zones|regions)\/([a-z0-9-]+)\/(networkEndpointGroups|instanceGroups)\/([a-z0-9-]+)$/.exec(
      url,
    );

  return match && match[1] === project ? { scope: match[3], kind: match[4], name: match[5] } : undefined;
};

/**
 * Reads the health of a GKE Service's network endpoint groups, and of the backend services an
 * Ingress, a Gateway or an L4 Service names, through the cluster's gate, within the budget.
 */
export const readGcpLoadBalancers = async (refs: readonly CloudLbRef[], options: GcpReadOptions): Promise<GcpRead> => {
  const { access, budget, limiter, memory, now, identity } = options;
  const project = identity.project ?? access.target.project;
  const location = identity.location ?? access.target.location;
  const read: GcpRead = { groups: [], notes: [] };

  if (!project) {
    read.notes.push("The cluster's project is not known: nothing was read.");

    return read;
  }

  const projectPath = `${compute}/projects/${encodeURIComponent(project)}`;
  const call = async <Result>(url: string, body?: unknown) => {
    if (!budget.take()) throw new OverBudget();

    return limiter.run(() =>
      access.request<Result>(
        "load-balancers",
        url,
        body === undefined
          ? { method: "GET" }
          : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } },
      ),
    );
  };

  const toTarget = (
    endpoint: { ipAddress?: string; port?: number; instance?: string },
    state: string | undefined,
  ): CloudTarget => ({
    id: endpoint.ipAddress ?? lastSegment(endpoint.instance),
    ...(endpoint.ipAddress ? { ip: endpoint.ipAddress } : {}),
    ...(endpoint.instance ? { instanceName: lastSegment(endpoint.instance) } : {}),
    ...(endpoint.port ? { port: Number(endpoint.port) } : {}),
    state: healthState(state),
    ...(state && state !== "HEALTHY" ? { reason: state } : {}),
  });

  const readNeg = async (name: string, zone: string, label: string) => {
    const answer = await call<{
      items?: {
        networkEndpoint?: { ipAddress?: string; port?: number; instance?: string };
        healths?: { healthState?: string }[];
      }[];
      nextPageToken?: string;
    }>(
      `${projectPath}/zones/${encodeURIComponent(zone)}/networkEndpointGroups/${encodeURIComponent(name)}/listNetworkEndpoints`,
      { healthStatus: "SHOW" },
    );
    const items = answer.items ?? [];

    read.groups.push({
      label: `NEG ${label}`,
      targetType: "ip",
      targets: items.slice(0, maxTargetsKept).map((item) =>
        // An endpoint without healths is in a group no load balancer with a health check uses.
        toTarget(item.networkEndpoint ?? {}, item.healths?.[0]?.healthState ?? "UNKNOWN"),
      ),
      ...(items.length > maxTargetsKept || answer.nextPageToken
        ? { more: Math.max(0, items.length - maxTargetsKept) }
        : {}),
    });
  };

  const readBackendService = async (name: string, regional: boolean) => {
    if (regional && !location) {
      read.notes.push(`The cluster's region is not known: the regional backend service ${name} was not read.`);

      return;
    }

    const base = regional
      ? `${projectPath}/regions/${encodeURIComponent(regionOf(location ?? ""))}/backendServices/${encodeURIComponent(name)}`
      : `${projectPath}/global/backendServices/${encodeURIComponent(name)}`;
    const key = `${regional ? "regional" : "global"}/${name}`;
    const known = memory.backendGroups.get(key);
    let groups = known && now() - known.at < metadataTtlMs ? known.groups : undefined;

    if (!groups) {
      const service = await call<{ backends?: { group?: string }[] }>(base);

      groups = (service.backends ?? []).map(({ group }) => group ?? "").filter(Boolean);
      memory.backendGroups.set(key, { groups, at: now() });
    }

    for (const group of groups) {
      const parsed = groupOfProject(group, project);

      if (!parsed) {
        read.notes.push(`A backend of ${name} is in another project: not read.`);
        continue;
      }

      const health = await call<{
        healthStatus?: { ipAddress?: string; port?: number; instance?: string; healthState?: string }[];
      }>(`${base}/getHealth`, { group });
      const statuses = health.healthStatus ?? [];

      read.groups.push({
        label: `${name} · ${parsed.kind === "networkEndpointGroups" ? "NEG" : "instance group"} ${parsed.scope}`,
        targetType: parsed.kind === "networkEndpointGroups" ? "ip" : "instance",
        targets: statuses.slice(0, maxTargetsKept).map((status) => toTarget(status, status.healthState)),
        ...(statuses.length > maxTargetsKept ? { more: statuses.length - maxTargetsKept } : {}),
      });
    }
  };

  try {
    for (const ref of refs) {
      if (ref.cloud !== "gcp") continue;

      if (ref.type === "negs") {
        for (const { name, zone, label } of ref.negs) {
          if (resourceName.test(name) && /^[a-z]+-[a-z]+\d+-[a-z]$/.test(zone)) {
            await notFoundAsNote(read, `The network endpoint group ${name} in ${zone}`, () =>
              readNeg(name, zone, label),
            );
          }
        }
      } else {
        for (const name of ref.names) {
          if (resourceName.test(name)) {
            await notFoundAsNote(read, `The backend service ${name}`, () => readBackendService(name, ref.regional));
          }
        }
      }
    }
  } catch (error) {
    if (!(error instanceof OverBudget)) throw error;
  }

  if (budget.notRead) {
    read.notes.push("Not everything was read: the calls one read may make were spent. The rest is read next time.");
  }

  return read;
};
