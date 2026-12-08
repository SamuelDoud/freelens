/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cloudLabels, cloudPurposeLabels } from "../common/clouds";
import { costOfUnits, findAwsSdkOperation, findHttpOperation } from "../common/operations";
import { CloudUnavailableError } from "../common/unavailable";

import type { CloudId, CloudPurpose } from "../common/clouds";
import type { CloudOperation } from "../common/operations";
import type { CloudPreferences } from "../common/preferences";
import type { CloudCallRecord } from "../common/state";
import type { CloudUnavailable } from "../common/unavailable";
import type { CloudFetch, CloudRequestInit, CloudResponse } from "./cloud-fetch";
import type { CloudUsage } from "./cloud-usage";

/** Who makes a call and what for: the cluster, its cloud, and the feature (or the credentials or the identity check). */
export interface CloudCallContext {
  readonly cloud: CloudId;
  readonly purpose: CloudPurpose;
  readonly cluster?: { readonly id: string; readonly name: string };
}

/** For a billed operation: how many units of its billing a call uses. */
export interface CloudCallUnits<Result> {
  /** Before it is made, from its request; one when undefined. */
  readonly estimate?: number;
  /** After, from its response; the estimate when it says nothing. */
  readonly actual?: (result: Result) => number | undefined;
}

export interface CloudGateDependencies {
  readonly preferences: () => CloudPreferences;
  /** Cloud calls are off for this cluster in its settings. */
  readonly clusterSwitchedOff: (clusterId: string) => boolean;
  readonly usage: Pick<CloudUsage, "reserve" | "record">;
  readonly now: () => number;
}

/** A request the read-only allowlist does not have: never sent. */
export class CloudOperationNotAllowedError extends Error {
  constructor(what: string) {
    super(`${what} is not on Freelens's read-only list of cloud operations, and was not sent`);
    this.name = "CloudOperationNotAllowedError";
  }
}

const errorDetail = (error: unknown): string => {
  if (error instanceof CloudUnavailableError) {
    return error.unavailable.reason;
  }

  if (error instanceof Error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

    return `${error.name}${status ? ` (${status})` : ""}`;
  }

  return String(error);
};

/**
 * The one place every cloud call goes through, before it is sent:
 * - the switches: cloud integration, the cloud, the feature, and the cluster's own;
 * - the read-only allowlist: an operation not on it, or not for this purpose, is never sent;
 * - the cost guard: a billed call reserves its estimate, and is refused past the month's limit;
 * - the log: every call, made or refused, with its result.
 */
export class CloudGate {
  constructor(private readonly dependencies: CloudGateDependencies) {}

  /** Why calls for this purpose are switched off, if they are. */
  switchedOff(context: Pick<CloudCallContext, "cloud" | "purpose" | "cluster">): CloudUnavailable | undefined {
    const preferences = this.dependencies.preferences();

    if (!preferences.enabled) {
      return { reason: "switched-off", message: "Cloud integration is off in Preferences → Cloud." };
    }

    if (!preferences.clouds[context.cloud]) {
      return { reason: "switched-off", message: `${cloudLabels[context.cloud]} is off in Preferences → Cloud.` };
    }

    if (context.purpose !== "credentials" && context.purpose !== "identity" && !preferences.features[context.purpose]) {
      return {
        reason: "switched-off",
        message: `${cloudPurposeLabels[context.purpose]} is off in Preferences → Cloud.`,
      };
    }

    if (context.cluster && this.dependencies.clusterSwitchedOff(context.cluster.id)) {
      return { reason: "switched-off", message: "Cloud calls are off for this cluster in its settings." };
    }

    return undefined;
  }

  private log(
    context: CloudCallContext,
    operation: string,
    started: number,
    result: CloudCallRecord["result"],
    extra: Partial<CloudCallRecord> = {},
  ) {
    this.dependencies.usage.record({
      time: started,
      ...(context.cluster ? { clusterId: context.cluster.id, clusterName: context.cluster.name } : {}),
      cloud: context.cloud,
      operation,
      purpose: context.purpose,
      billed: false,
      result,
      durationMs: Math.max(0, this.dependencies.now() - started),
      ...extra,
    });
  }

  private refuse(context: CloudCallContext, operation: string, unavailable: CloudUnavailable): never {
    this.log(context, operation, this.dependencies.now(), "refused", { detail: unavailable.message });

    throw new CloudUnavailableError(unavailable);
  }

  /** Makes one call of an allowed operation, or refuses it with why. */
  async call<Result>(
    context: CloudCallContext,
    operation: CloudOperation | undefined,
    what: string,
    perform: () => Promise<Result>,
    units: CloudCallUnits<Result> = {},
  ): Promise<Result> {
    if (!operation || operation.cloud !== context.cloud) {
      this.log(context, what, this.dependencies.now(), "refused", { detail: "not on the read-only list" });

      throw new CloudOperationNotAllowedError(what);
    }

    if (!operation.purposes.includes(context.purpose)) {
      this.log(context, operation.id, this.dependencies.now(), "refused", {
        detail: `not for ${cloudPurposeLabels[context.purpose]}`,
      });

      throw new CloudOperationNotAllowedError(`${operation.id} for ${cloudPurposeLabels[context.purpose]}`);
    }

    const off = this.switchedOff(context);

    if (off) {
      this.refuse(context, operation.id, off);
    }

    const estimatedUsd = costOfUnits(operation, units.estimate ?? 1);
    const { decision, reservation } = operation.billing
      ? this.dependencies.usage.reserve(estimatedUsd, context.cluster)
      : { decision: { allowed: true as const }, reservation: undefined };

    if (!decision.allowed) {
      this.refuse(context, operation.id, { reason: "switched-off", message: decision.message });
    }

    const started = this.dependencies.now();
    const billed = { billed: Boolean(operation.billing), ...(operation.billing ? { estimatedUsd } : {}) };

    try {
      const result = await perform();
      const costUsd = operation.billing ? costOfUnits(operation, units.actual?.(result) ?? units.estimate ?? 1) : 0;

      reservation?.settle(costUsd);
      this.log(context, operation.id, started, "ok", { ...billed, ...(operation.billing ? { costUsd } : {}) });

      return result;
    } catch (error) {
      // Clouds do not bill a request they refused or failed.
      reservation?.settle(0);
      this.log(context, operation.id, started, "error", {
        ...billed,
        ...(operation.billing ? { costUsd: 0 } : {}),
        detail: errorDetail(error),
      });

      throw error;
    }
  }

  /** A REST call, allowed by its method and URL. */
  fetch(
    context: CloudCallContext,
    fetch: CloudFetch,
    url: string,
    init: CloudRequestInit,
    units: CloudCallUnits<CloudResponse> = {},
  ): Promise<CloudResponse> {
    const operation = findHttpOperation(init.method, url);
    const what = (() => {
      try {
        const parsed = new URL(url);

        return `${init.method.toUpperCase()} ${parsed.host}${parsed.pathname}`;
      } catch {
        return `${init.method.toUpperCase()} ${url}`;
      }
    })();

    return this.call(context, operation, what, () => fetch(url, init), units);
  }

  /**
   * A middleware for an AWS SDK client, which puts every command the client sends through the gate:
   * a command not on the list never reaches the network.
   */
  awsMiddleware(
    context: CloudCallContext,
    unitsOf: (operation: CloudOperation, input: unknown) => CloudCallUnits<unknown> = () => ({}),
  ) {
    return (
      next: (args: { input: unknown }) => Promise<unknown>,
      handlerContext: { clientName?: string; commandName?: string },
    ) =>
      (args: { input: unknown }) => {
        const operation = findAwsSdkOperation(handlerContext.clientName ?? "", handlerContext.commandName ?? "");

        return this.call(
          context,
          operation,
          `${handlerContext.clientName}.${handlerContext.commandName}`,
          () => next(args),
          operation ? (unitsOf(operation, args.input) as CloudCallUnits<unknown>) : {},
        );
      };
  }
}
