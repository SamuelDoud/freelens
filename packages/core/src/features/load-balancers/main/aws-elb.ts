/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudIdentity } from "../../cloud/common/identity";
import type { AwsClusterAccess } from "../../cloud/main/aws/aws-access";
import type { CloudLbRef, CloudLoadBalancer, CloudTarget, CloudTargetGroup, CloudTargetState } from "../common/cloud";
import type { CallBudget, CallLimiter } from "./budget";

/** What one read of AWS load balancers learns, before it becomes a result. */
export interface AwsRead {
  readonly loadBalancers: CloudLoadBalancer[];
  readonly groups: CloudTargetGroup[];
  readonly notes: string[];
}

interface TargetGroupMeta {
  readonly arn: string;
  readonly name: string;
  readonly protocol?: string;
  readonly port?: string;
  readonly targetType?: string;
  readonly healthCheck?: string;
  readonly loadBalancerArns: readonly string[];
}

/** What is kept between reads of one cluster: a target group's load balancer and settings seldom change. */
export interface AwsMemory {
  readonly targetGroups: Map<string, { readonly meta: TargetGroupMeta; readonly at: number }>;
  /** Load balancers whose tags proved, or disproved, that they belong to the cluster. */
  readonly owned: Map<string, { readonly owned: boolean; readonly at: number }>;
}

export const metadataTtlMs = 60 * 60_000;
/** The most targets kept of one target group; the rest are counted. */
export const maxTargetsKept = 200;

export interface AwsReadOptions {
  readonly access: AwsClusterAccess;
  readonly identity: CloudIdentity;
  readonly budget: CallBudget;
  readonly limiter: CallLimiter;
  readonly memory: AwsMemory;
  readonly now: () => number;
  /** The details also read the listeners; the background sweep does not. */
  readonly listeners: boolean;
}

/** The call could not be made for want of calls in the budget. */
class OverBudget extends Error {}

const partitionOf = (region: string) =>
  region.startsWith("cn-") ? "aws-cn" : region.startsWith("us-gov-") ? "aws-us-gov" : "aws";

/** A target group ARN of the cluster's own account, region and partition; anything else is refused. */
export const isOwnTargetGroupArn = (arn: string, identity: CloudIdentity) => {
  const region = identity.region ?? "";
  const account = identity.account;
  const match =
    /^arn:([a-z-]+):elasticloadbalancing:([a-z0-9-]+):(\d{12}):targetgroup\/[A-Za-z0-9-]{1,32}\/[0-9a-f]{16}$/.exec(
      arn,
    );

  return Boolean(match && match[1] === partitionOf(region) && match[2] === region && account && match[3] === account);
};

const validName = (name: string) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$/.test(name);

const members = <T = any>(value: any): T[] => (Array.isArray(value?.member) ? value.member : []);

const v2State = (state: string | undefined): CloudTargetState => {
  switch (state) {
    case "healthy":
      return "healthy";
    case "unhealthy":
      return "unhealthy";
    case "initial":
      return "initial";
    case "draining":
    case "unhealthy.draining":
      return "draining";
    case "unused":
      return "unused";
    case "unavailable":
      return "unavailable";
    default:
      return "unknown";
  }
};

const classicState = (state: string | undefined): CloudTargetState =>
  state === "InService" ? "healthy" : state === "OutOfService" ? "unhealthy" : "unknown";

const lbTypeWords: Record<string, string> = {
  network: "Network Load Balancer",
  application: "Application Load Balancer",
  gateway: "Gateway Load Balancer",
};

const chunks = <T>(items: readonly T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

const listParams = (name: string, values: readonly string[]) =>
  Object.fromEntries(values.map((value, index) => [`${name}.member.${index + 1}`, value]));

const errorCode = (error: unknown) =>
  String((error as { name?: string; code?: string })?.code ?? (error as { name?: string })?.name ?? "");

export const isThrottling = (error: unknown) =>
  /^(Throttling|ThrottlingException|RequestLimitExceeded|TooManyRequestsException)$/.test(errorCode(error));

const isNotFound = (error: unknown) => /NotFound$/.test(errorCode(error));

/**
 * Reads the AWS load balancers behind an object: Elastic Load Balancing v2 (NLB, ALB) and Classic,
 * through the cluster's gate, within the budget. A load balancer found by its name counts only when
 * its tags name the cluster.
 */
export const readAwsLoadBalancers = async (refs: readonly CloudLbRef[], options: AwsReadOptions): Promise<AwsRead> => {
  const { access, budget, limiter, memory, now, identity } = options;
  const read: AwsRead = { loadBalancers: [], groups: [], notes: [] };
  const call = async (api: "elbv2" | "elb", action: string, params: Record<string, string>) => {
    if (!budget.take()) throw new OverBudget();

    return limiter.run(() => access.query("load-balancers", api, action, params));
  };
  const clusterName = identity.clusterName ?? access.target.clusterName;

  const describeTargetGroups = async (arns: readonly string[]) => {
    const unknown = arns.filter((arn) => {
      const known = memory.targetGroups.get(arn);

      return !known || now() - known.at > metadataTtlMs;
    });

    for (const batch of chunks(unknown, 20)) {
      const answer = await call("elbv2", "DescribeTargetGroups", listParams("TargetGroupArns", batch));

      for (const group of members(answer?.TargetGroups)) remember(group);
    }

    return arns
      .map((arn) => memory.targetGroups.get(arn)?.meta)
      .filter((meta): meta is TargetGroupMeta => Boolean(meta));
  };

  const remember = (group: any): TargetGroupMeta => {
    const meta: TargetGroupMeta = {
      arn: String(group.TargetGroupArn),
      name: String(group.TargetGroupName ?? ""),
      ...(group.Protocol ? { protocol: String(group.Protocol) } : {}),
      ...(group.Port ? { port: String(group.Port) } : {}),
      ...(group.TargetType ? { targetType: String(group.TargetType) } : {}),
      ...(group.HealthCheckProtocol
        ? {
            healthCheck: `${group.HealthCheckProtocol} ${group.HealthCheckPort ?? "traffic-port"}${group.HealthCheckPath ? ` ${group.HealthCheckPath}` : ""}`,
          }
        : {}),
      loadBalancerArns: members<string>(group.LoadBalancerArns).map(String),
    };

    memory.targetGroups.set(meta.arn, { meta, at: now() });

    return meta;
  };

  const describeLoadBalancers = async (params: Record<string, string>) => {
    const answer = await call("elbv2", "DescribeLoadBalancers", params);

    return members(answer?.LoadBalancers);
  };

  const addLoadBalancer = async (lb: any) => {
    const listeners = options.listeners
      ? await call("elbv2", "DescribeListeners", { LoadBalancerArn: String(lb.LoadBalancerArn) })
          .then((answer) => members(answer?.Listeners).map((listener: any) => `${listener.Protocol} ${listener.Port}`))
          .catch((error) => {
            if (error instanceof OverBudget) return undefined;
            throw error;
          })
      : undefined;

    read.loadBalancers.push({
      name: String(lb.LoadBalancerName),
      type: lbTypeWords[String(lb.Type)] ?? String(lb.Type ?? "Load Balancer"),
      ...(lb.Scheme ? { scheme: String(lb.Scheme) } : {}),
      ...(lb.State?.Code ? { state: String(lb.State.Code) } : {}),
      ...(lb.State?.Reason ? { stateReason: String(lb.State.Reason) } : {}),
      ...(listeners ? { listeners } : {}),
    });
  };

  const readTargetHealth = async (meta: TargetGroupMeta, label: string) => {
    const answer = await call("elbv2", "DescribeTargetHealth", { TargetGroupArn: meta.arn });
    const all = members(answer?.TargetHealthDescriptions);
    const targets: CloudTarget[] = all.slice(0, maxTargetsKept).map((description: any) => {
      const id = String(description.Target?.Id ?? "");
      const health = description.TargetHealth ?? {};

      return {
        id,
        ...(/^\d+\.\d+\.\d+\.\d+$|:/.test(id) ? { ip: id } : {}),
        ...(description.Target?.Port ? { port: Number(description.Target.Port) } : {}),
        state: v2State(health.State),
        ...(health.Reason ? { reason: String(health.Reason) } : {}),
        ...(health.Description ? { description: String(health.Description) } : {}),
      };
    });

    read.groups.push({
      label,
      ...(meta.targetType === "instance" || meta.targetType === "ip" ? { targetType: meta.targetType } : {}),
      ...(meta.healthCheck ? { healthCheck: meta.healthCheck } : {}),
      targets,
      ...(all.length > maxTargetsKept ? { more: all.length - maxTargetsKept } : {}),
    });
  };

  const tagsOf = (tags: any) => new Map(members(tags).map((tag: any) => [String(tag.Key), String(tag.Value ?? "")]));

  /** A load balancer's tags name this cluster, and the Service when they name one. */
  const ownedBy = (tags: Map<string, string>, service: string | undefined) => {
    const cluster =
      tags.has(`kubernetes.io/cluster/${clusterName}`) || tags.get("elbv2.k8s.aws/cluster") === clusterName;
    const taggedService = tags.get("kubernetes.io/service-name") ?? tags.get("service.k8s.aws/stack");

    return cluster && (!service || !taggedService || taggedService === service);
  };

  const readV2ByName = async (name: string, service: string | undefined) => {
    let lbs: any[];

    try {
      lbs = await describeLoadBalancers(listParams("Names", [name]));
    } catch (error) {
      if (isNotFound(error)) {
        read.notes.push(`No load balancer named ${name} was found in the cluster's account and region.`);

        return;
      }

      throw error;
    }

    const lb = lbs[0];

    if (!lb) return;

    const arn = String(lb.LoadBalancerArn);
    const known = memory.owned.get(arn);
    let owned = known && now() - known.at < metadataTtlMs ? known.owned : undefined;

    if (owned === undefined) {
      const answer = await call("elbv2", "DescribeTags", listParams("ResourceArns", [arn]));

      owned = ownedBy(tagsOf(members(answer?.TagDescriptions)[0]?.Tags), service);
      memory.owned.set(arn, { owned, at: now() });
    }

    if (!owned) {
      read.notes.push(`A load balancer named ${name} exists, but its tags do not name this cluster: it was not read.`);

      return;
    }

    await addLoadBalancer(lb);

    const answer = await call("elbv2", "DescribeTargetGroups", { LoadBalancerArn: arn });

    for (const group of members(answer?.TargetGroups)) {
      const meta = remember(group);

      await readTargetHealth(meta, `${meta.protocol ?? ""} ${meta.port ?? ""}`.trim() || meta.name);
    }
  };

  const readClassic = async (name: string, service: string | undefined) => {
    let lb: any;

    try {
      const answer = await call("elb", "DescribeLoadBalancers", listParams("LoadBalancerNames", [name]));

      lb = members(answer?.LoadBalancerDescriptions)[0];
    } catch (error) {
      if (isNotFound(error)) {
        read.notes.push(`No Classic Load Balancer named ${name} was found in the cluster's account and region.`);

        return;
      }

      throw error;
    }

    if (!lb) return;

    const key = `classic/${name}`;
    const known = memory.owned.get(key);
    let owned = known && now() - known.at < metadataTtlMs ? known.owned : undefined;

    if (owned === undefined) {
      const answer = await call("elb", "DescribeTags", listParams("LoadBalancerNames", [name]));

      owned = ownedBy(tagsOf(members(answer?.TagDescriptions)[0]?.Tags), service);
      memory.owned.set(key, { owned, at: now() });
    }

    if (!owned) {
      read.notes.push(
        `A Classic Load Balancer named ${name} exists, but its tags do not name this cluster: it was not read.`,
      );

      return;
    }

    read.loadBalancers.push({
      name,
      type: "Classic Load Balancer",
      ...(lb.Scheme ? { scheme: String(lb.Scheme) } : {}),
      state: "active",
      listeners: members(lb.ListenerDescriptions).map(
        (description: any) => `${description.Listener?.Protocol} ${description.Listener?.LoadBalancerPort}`,
      ),
    });

    const health = await call("elb", "DescribeInstanceHealth", { LoadBalancerName: name });
    const states = members(health?.InstanceStates);

    read.groups.push({
      label: "instances",
      targetType: "instance",
      ...(lb.HealthCheck?.Target ? { healthCheck: String(lb.HealthCheck.Target) } : {}),
      targets: states.slice(0, maxTargetsKept).map((state: any) => ({
        id: String(state.InstanceId),
        state: classicState(state.State),
        ...(state.ReasonCode && state.ReasonCode !== "N/A" ? { reason: String(state.ReasonCode) } : {}),
        ...(state.Description && state.Description !== "N/A" ? { description: String(state.Description) } : {}),
      })),
      ...(states.length > maxTargetsKept ? { more: states.length - maxTargetsKept } : {}),
    });
  };

  try {
    for (const ref of refs) {
      if (ref.cloud !== "aws") continue;

      if (ref.type === "target-groups") {
        const allowed = ref.targetGroups.filter(({ arn }) => isOwnTargetGroupArn(arn, identity));
        const refused = ref.targetGroups.length - allowed.length;

        if (refused) {
          read.notes.push(
            `${refused} target group${refused === 1 ? " is" : "s are"} not of the cluster's account and region: not read.`,
          );
        }

        const metas = await describeTargetGroups(allowed.map(({ arn }) => arn));
        const lbArns = [...new Set(metas.flatMap((meta) => meta.loadBalancerArns))];

        for (const batch of chunks(lbArns, 20)) {
          for (const lb of await describeLoadBalancers(listParams("LoadBalancerArns", batch)))
            await addLoadBalancer(lb);
        }

        for (const { arn, label } of allowed) {
          const meta = memory.targetGroups.get(arn)?.meta;

          if (meta) await readTargetHealth(meta, label);
          else read.notes.push(`The target group of ${label} was not found.`);
        }
      } else if (ref.type === "load-balancer") {
        if (!validName(ref.name)) continue;

        await (ref.classic ? readClassic(ref.name, ref.service) : readV2ByName(ref.name, ref.service));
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
