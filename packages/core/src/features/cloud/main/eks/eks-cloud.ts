/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { matchesKubeconfigServer } from "../../common/endpoint";
import { classifyAwsError } from "../aws/aws-errors";

import type {
  Addon,
  ClusterVersionInformation,
  Cluster as EksCluster,
  Insight,
  InsightSummary,
  Nodegroup,
} from "@aws-sdk/client-eks";

import type { CloudIdentity } from "../../common/identity";
import type {
  CloudHealthIssue,
  CloudPostureReport,
  CloudUpgradeInsight,
  InsightStatus,
  PostureAddon,
  PostureNodeGroup,
  PostureSubnet,
  VersionSupport,
} from "../../common/posture";
import type { AwsTarget } from "../../common/target";
import type { CloudUnavailable } from "../../common/unavailable";
import type { AwsClusterAccess } from "../aws/aws-access";

/** At most this many add-ons and node groups are read in a posture run; more are noted, not read. */
export const maxAddons = 30;
export const maxNodeGroups = 50;
/** At most this many insights that are not passing are read in detail. */
export const maxInsightDetails = 20;
const concurrency = 4;

/** Runs `work` over `items` a few at a time, in order of the items. */
export const mapLimited = async <Item, Result>(
  items: readonly Item[],
  limit: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> => {
  const results: Result[] = new Array(items.length);
  let next = 0;

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;

        results[index] = await work(items[index]);
      }
    }),
  );

  return results;
};

/**
 * Whether DescribeCluster found the kubeconfig's cluster: its endpoint must be the kubeconfig's
 * server. Anything else stops every cloud call for the cluster.
 */
export const eksIdentityOf = (
  cluster: EksCluster | undefined,
  target: AwsTarget,
  server: string,
): CloudIdentity | CloudUnavailable => {
  if (!cluster?.endpoint) {
    return {
      reason: "identity-mismatch",
      message: `EKS has no cluster ${target.clusterName} in ${target.region} for the profile ${target.profile ?? "default"}.`,
    };
  }

  if (!matchesKubeconfigServer([cluster.endpoint], server)) {
    return {
      reason: "identity-mismatch",
      message: `The EKS cluster ${target.clusterName} in ${target.region} has the endpoint ${cluster.endpoint}, not the kubeconfig's ${server}: no cloud call is made for this cluster.`,
    };
  }

  const arn = /^arn:[^:]+:eks:[^:]+:(\d{12}):/.exec(cluster.arn ?? "");

  return {
    endpoint: cluster.endpoint,
    region: target.region,
    clusterName: cluster.name ?? target.clusterName,
    ...(arn ? { account: arn[1] } : target.account ? { account: target.account } : {}),
    status: Object.fromEntries(
      [
        ["version", cluster.version],
        ["platformVersion", cluster.platformVersion],
        ["status", cluster.status],
      ].filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
  };
};

/** Looks the cluster up with the tied credentials. */
export const describeEksCluster = async (access: AwsClusterAccess, purpose: "identity" | "posture") => {
  const [eks, { DescribeClusterCommand }] = await Promise.all([access.eks(purpose), import("@aws-sdk/client-eks")]);

  return (await eks.send(new DescribeClusterCommand({ name: access.target.clusterName }))).cluster;
};

const issuesOf = (
  issues:
    | readonly { readonly code?: unknown; readonly message?: string; readonly resourceIds?: readonly string[] }[]
    | undefined,
): CloudHealthIssue[] =>
  (issues ?? []).map((issue) => ({
    code: String(issue.code ?? "Unknown"),
    message: issue.message ?? "",
    resources: issue.resourceIds?.length ?? 0,
  }));

const versionSupportOf = (status: string | undefined): VersionSupport =>
  status === "STANDARD_SUPPORT"
    ? "standard"
    : status === "EXTENDED_SUPPORT"
      ? "extended"
      : status === "UNSUPPORTED"
        ? "unsupported"
        : "unknown";

/** The numbers of an add-on version such as `v1.18.3-eksbuild.2`, for ordering. */
const addonVersionKey = (version: string) => (version.match(/\d+/g) ?? []).map(Number);

export const compareAddonVersions = (left: string, right: string) => {
  const a = addonVersionKey(left);
  const b = addonVersionKey(right);

  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);

    if (difference !== 0) return difference;
  }

  return 0;
};

/**
 * When a node image was built, from its EKS release version: Amazon Linux AMIs end in the build
 * date (`1.30.0-20240625`), Windows ones are a date (`2024.06.25`). Others, such as Bottlerocket's
 * or a custom AMI id, do not say.
 */
export const imageBuiltAt = (releaseVersion: string | undefined): number | undefined => {
  const match =
    /-(\d{4})(\d{2})(\d{2})$/.exec(releaseVersion ?? "") ?? /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(releaseVersion ?? "");

  if (!match) {
    return undefined;
  }

  const [year, month, day] = match.slice(1).map(Number);

  if (year < 2018 || month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }

  return Date.UTC(year, month - 1, day);
};

const usableIps = (cidr: string | undefined) => {
  const prefix = Number(/\/(\d+)$/.exec(cidr ?? "")?.[1]);

  // AWS reserves five addresses of every subnet.
  return Number.isFinite(prefix) && prefix <= 32 ? 2 ** (32 - prefix) - 5 : undefined;
};

export const subnetsOf = (answer: Record<string, any> | undefined): PostureSubnet[] =>
  ((answer?.subnetSet?.item ?? []) as Record<string, string>[]).map((item) => {
    const available = Number(item.availableIpAddressCount);

    return {
      id: item.subnetId,
      ...(item.availabilityZone ? { zone: item.availabilityZone } : {}),
      ...(item.cidrBlock ? { cidr: item.cidrBlock, totalIps: usableIps(item.cidrBlock) } : {}),
      ...(item.cidrBlock && Number.isFinite(available) ? { availableIps: available } : {}),
    };
  });

/** Every page of a list call, up to `maxItems`; whether more were left. */
const listAll = async <Item>(
  page: (nextToken: string | undefined) => Promise<{ items: Item[]; nextToken?: string }>,
  maxItems: number,
): Promise<{ items: Item[]; truncated: boolean }> => {
  const items: Item[] = [];
  let token: string | undefined;

  do {
    const result = await page(token);

    items.push(...result.items);
    token = result.nextToken;
  } while (token && items.length < maxItems);

  return { items: items.slice(0, maxItems), truncated: items.length > maxItems || Boolean(token) };
};

/**
 * The posture of an EKS cluster: its configuration from DescribeCluster, its version's support,
 * its add-ons and node groups, and the free addresses of its subnets. A part that cannot be read
 * is noted, and the rest is read.
 */
export const readEksPosture = async (
  access: AwsClusterAccess,
  cluster: EksCluster,
  now: () => number,
): Promise<CloudPostureReport> => {
  const eks = await access.eks("posture");
  const commands = await import("@aws-sdk/client-eks");
  const clusterName = cluster.name ?? access.target.clusterName;
  const notes: string[] = [];
  const failed = (what: string, permission: string) => (error: unknown) => {
    notes.push(`${what} were not read: ${classifyAwsError(error, access.target, permission).message}`);

    return undefined;
  };

  const vpc = cluster.resourcesVpcConfig;
  const publicCidrs = vpc?.publicAccessCidrs ?? (vpc?.endpointPublicAccess ? ["0.0.0.0/0"] : []);
  const logging = (cluster.logging?.clusterLogging ?? []).flatMap((setup) =>
    (setup.types ?? []).map((type) => ({ type: String(type), enabled: Boolean(setup.enabled) })),
  );

  const versionInfo: ClusterVersionInformation | undefined = cluster.version
    ? await eks
        .send(new commands.DescribeClusterVersionsCommand({ clusterVersions: [cluster.version] }))
        .then((answer) => answer.clusterVersions?.find((each) => each.clusterVersion === cluster.version))
        .catch(failed("The version's support dates", "eks:DescribeClusterVersions"))
    : undefined;

  const addons = await listAll(async (nextToken) => {
    const answer = await eks.send(new commands.ListAddonsCommand({ clusterName, maxResults: 100, nextToken }));

    return { items: answer.addons ?? [], nextToken: answer.nextToken };
  }, maxAddons)
    .then(async ({ items, truncated }) => {
      if (truncated) notes.push(`Only the first ${maxAddons} add-ons were read.`);

      return mapLimited(items, concurrency, async (addonName): Promise<PostureAddon> => {
        const addon: Addon | undefined = (await eks.send(new commands.DescribeAddonCommand({ clusterName, addonName })))
          .addon;
        const versions = cluster.version
          ? await eks
              .send(new commands.DescribeAddonVersionsCommand({ addonName, kubernetesVersion: cluster.version }))
              .then((answer) =>
                (answer.addons ?? [])
                  .filter((each) => each.addonName === addonName)
                  .flatMap((each) => (each.addonVersions ?? []).map((version) => version.addonVersion ?? "")),
              )
              .catch(() => [] as string[])
          : [];
        const newest = versions.filter(Boolean).sort(compareAddonVersions).pop();

        return {
          name: addonName,
          ...(addon?.addonVersion ? { version: addon.addonVersion } : {}),
          ...(addon?.status ? { status: String(addon.status) } : {}),
          issues: issuesOf(addon?.health?.issues),
          ...(newest && addon?.addonVersion && compareAddonVersions(newest, addon.addonVersion) > 0
            ? { newerVersion: newest }
            : {}),
        };
      });
    })
    .catch(failed("Add-ons", "eks:ListAddons, eks:DescribeAddon"));

  const nodeGroups = await listAll(async (nextToken) => {
    const answer = await eks.send(new commands.ListNodegroupsCommand({ clusterName, maxResults: 100, nextToken }));

    return { items: answer.nodegroups ?? [], nextToken: answer.nextToken };
  }, maxNodeGroups)
    .then(async ({ items, truncated }) => {
      if (truncated) notes.push(`Only the first ${maxNodeGroups} node groups were read.`);

      return mapLimited(items, concurrency, async (nodegroupName): Promise<PostureNodeGroup> => {
        const group: Nodegroup | undefined = (
          await eks.send(new commands.DescribeNodegroupCommand({ clusterName, nodegroupName }))
        ).nodegroup;
        const built = imageBuiltAt(group?.releaseVersion);

        return {
          name: nodegroupName,
          kind: "NodeGroup",
          ...(group?.version ? { kubernetesVersion: group.version } : {}),
          ...(group?.releaseVersion ? { imageRelease: group.releaseVersion } : {}),
          ...(built !== undefined ? { imageBuiltAt: built } : {}),
          ...(group?.status ? { status: String(group.status) } : {}),
          issues: issuesOf(group?.health?.issues),
        };
      });
    })
    .catch(failed("Node groups", "eks:ListNodegroups, eks:DescribeNodegroup"));

  const subnetIds = (vpc?.subnetIds ?? []).slice(0, 16);
  const subnets = subnetIds.length
    ? await access
        .ec2Query(
          "posture",
          "DescribeSubnets",
          Object.fromEntries(subnetIds.map((id, index) => [`SubnetId.${index + 1}`, id])),
        )
        .then(subnetsOf)
        .catch(failed("The subnets' free addresses", "ec2:DescribeSubnets"))
    : undefined;

  const supportType = cluster.upgradePolicy?.supportType;

  return {
    provider: "eks",
    clusterName,
    location: access.target.region,
    readAt: now(),
    ...(vpc
      ? {
          endpoint: {
            publicAccess: Boolean(vpc.endpointPublicAccess),
            openToInternet:
              Boolean(vpc.endpointPublicAccess) && publicCidrs.some((cidr) => cidr === "0.0.0.0/0" || cidr === "::/0"),
            publicCidrs,
          },
        }
      : {}),
    ...(cluster.logging
      ? {
          logging: {
            enabled: logging.filter(({ enabled }) => enabled).map(({ type }) => type),
            disabled: logging.filter(({ enabled }) => !enabled).map(({ type }) => type),
          },
        }
      : {}),
    secretsEncryptedWithOwnKey: (cluster.encryptionConfig ?? []).some((config) =>
      (config.resources ?? []).includes("secrets"),
    ),
    ...(cluster.version
      ? {
          version: {
            current: cluster.version,
            support: versionSupportOf(versionInfo?.versionStatus),
            ...(versionInfo?.endOfStandardSupportDate
              ? { endOfStandardSupport: versionInfo.endOfStandardSupportDate.getTime() }
              : {}),
            ...(versionInfo?.endOfExtendedSupportDate
              ? { endOfExtendedSupport: versionInfo.endOfExtendedSupportDate.getTime() }
              : {}),
            ...(supportType ? { extendedSupportPolicy: supportType === "EXTENDED" } : {}),
          },
        }
      : {}),
    ...(cluster.status ? { status: String(cluster.status) } : {}),
    healthIssues: issuesOf(cluster.health?.issues),
    ...(addons ? { addons } : {}),
    ...(nodeGroups ? { nodeGroups } : {}),
    ...(subnets ? { subnets } : {}),
    notes,
  };
};

const insightStatusOf = (status: string | undefined): InsightStatus =>
  status === "PASSING" ? "passing" : status === "WARNING" ? "warning" : status === "ERROR" ? "error" : "unknown";

const insightOf = (summary: InsightSummary, detail: Insight | undefined): CloudUpgradeInsight => ({
  id: summary.id ?? detail?.id ?? "",
  provider: "eks",
  title: detail?.name ?? summary.name ?? "EKS insight",
  category: String(detail?.category ?? summary.category ?? ""),
  status: insightStatusOf(detail?.insightStatus?.status ?? summary.insightStatus?.status),
  description:
    detail?.insightStatus?.reason ?? summary.insightStatus?.reason ?? detail?.description ?? summary.description ?? "",
  ...(detail?.recommendation ? { recommendation: detail.recommendation } : {}),
  ...((detail?.kubernetesVersion ?? summary.kubernetesVersion)
    ? { kubernetesVersion: detail?.kubernetesVersion ?? summary.kubernetesVersion }
    : {}),
  deprecations: (detail?.categorySpecificSummary?.deprecationDetails ?? []).map((deprecation) => ({
    api: deprecation.usage ?? "",
    ...(deprecation.replacedWith ? { replacement: deprecation.replacedWith } : {}),
    ...(deprecation.stopServingVersion ? { stopServingVersion: deprecation.stopServingVersion } : {}),
    clients: (deprecation.clientStats ?? []).map((client) => ({
      userAgent: client.userAgent ?? "",
      requests: client.numberOfRequestsLast30Days ?? 0,
      ...(client.lastRequestTime ? { lastRequest: client.lastRequestTime.getTime() } : {}),
    })),
  })),
});

/**
 * EKS cluster insights about an upgrade to `targetVersion`: the summaries, and the details of the
 * ones that are not passing, which name the clients of deprecated APIs. EKS refreshes them daily;
 * Freelens never asks for a refresh, which is a write.
 */
export const readEksInsights = async (
  access: AwsClusterAccess,
  targetVersion: string,
): Promise<{ insights: CloudUpgradeInsight[]; notes: string[] }> => {
  const eks = await access.eks("upgrade-insights");
  const { DescribeInsightCommand, ListInsightsCommand } = await import("@aws-sdk/client-eks");
  const clusterName = access.target.clusterName;
  const notes: string[] = [];
  const { items, truncated } = await listAll(async (nextToken) => {
    const answer = await eks.send(
      new ListInsightsCommand({
        clusterName,
        filter: { categories: ["UPGRADE_READINESS"], kubernetesVersions: [targetVersion] },
        maxResults: 100,
        nextToken,
      }),
    );

    return { items: answer.insights ?? [], nextToken: answer.nextToken };
  }, 300);

  if (truncated) notes.push("Only the first 300 insights were read.");

  const failing = items.filter((summary) => insightStatusOf(summary.insightStatus?.status) !== "passing");

  if (failing.length > maxInsightDetails) {
    notes.push(`Only ${maxInsightDetails} of the ${failing.length} insights that are not passing were read in detail.`);
  }

  const details = new Map<string, Insight | undefined>();

  await mapLimited(failing.slice(0, maxInsightDetails), concurrency, async (summary) => {
    if (!summary.id) return;

    const detail = await eks
      .send(new DescribeInsightCommand({ clusterName, id: summary.id }))
      .then((answer) => answer.insight)
      .catch((error) => {
        notes.push(
          `The insight ${summary.name ?? summary.id} was not read in detail: ${classifyAwsError(error, access.target, "eks:DescribeInsight").message}`,
        );

        return undefined;
      });

    details.set(summary.id, detail);
  });

  return { insights: items.map((summary) => insightOf(summary, details.get(summary.id ?? ""))), notes };
};
