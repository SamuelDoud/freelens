/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestTimeoutMs, totalOnly, unavailableFromStatus, unreachable } from "./source-runner";

import type { CatalogId } from "../../common/catalog";
import type { NodeSignal, ObjectsMapping, SourceDefinition, Unavailable } from "../../common/provider";
import type { StatusCheck, WebhookView } from "../../common/summary";
import type { MetricResult, SourceContext, SourceResult, SourceRunner } from "./source-runner";

const metadataOnly = "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1,application/json";

/** Pending pods counted up to this many; past it the page says "at least". */
export const unscheduledPodsLimit = 500;

const shownWebhooks = 100;

/** Webhook configurations and API server leases change rarely: read every few minutes. */
const slowQueryMs = 5 * 60_000;

const leaseNames = ["kube-scheduler", "kube-controller-manager"] as const;

class RequestError extends Error {
  constructor(readonly unavailable: Unavailable) {
    super(unavailable.message);
  }
}

interface Lease {
  spec?: { holderIdentity?: string; renewTime?: string; leaseDurationSeconds?: number };
}

interface WebhookConfiguration {
  metadata?: { name?: string };
  webhooks?: { name?: string; failurePolicy?: string; timeoutSeconds?: number; sideEffects?: string }[];
}

/** A lease is renewed when its last renewal is younger than twice its duration, with room for clock skew. */
export const leaseCheck = (name: string, lease: Lease, now: number): StatusCheck => {
  const renewed = Date.parse(lease.spec?.renewTime ?? "");
  const durationMs = (lease.spec?.leaseDurationSeconds ?? 15) * 1000;

  if (!Number.isFinite(renewed)) {
    return { name, ok: false, message: "never renewed" };
  }

  const ageSeconds = Math.max(0, Math.round((now - renewed) / 1000));
  const ok = now - renewed <= Math.max(2 * durationMs, 60_000);

  return { name, ok, message: ok ? `renewed ${ageSeconds} s ago` : `not renewed for ${ageSeconds} s` };
};

/** The webhooks of the configurations, at most `shownWebhooks`. */
export const webhooksOf = (
  validating: readonly WebhookConfiguration[],
  mutating: readonly WebhookConfiguration[],
): { list: WebhookView[]; hidden: number } => {
  const all = [
    ...mutating.map((configuration) => ({ configuration, type: "mutating" as const })),
    ...validating.map((configuration) => ({ configuration, type: "validating" as const })),
  ].flatMap(({ configuration, type }) =>
    (configuration.webhooks ?? []).map(
      (webhook): WebhookView => ({
        configuration: configuration.metadata?.name ?? "",
        name: webhook.name ?? "",
        type,
        failurePolicy: webhook.failurePolicy ?? "Fail",
        timeoutSeconds: webhook.timeoutSeconds ?? 10,
        ...(webhook.sideEffects ? { sideEffects: webhook.sideEffects } : {}),
      }),
    ),
  );

  return { list: all.slice(0, shownWebhooks), hidden: Math.max(0, all.length - shownWebhooks) };
};

/**
 * Bounded reads of objects: two Lease GETs and a list of unscheduled pods with a limit at each
 * sample; the webhook configurations and the API servers' identity leases every few minutes; one
 * node once. Never a watch.
 */
export class ObjectsSourceRunner implements SourceRunner {
  private lastSlowQuery = Number.NEGATIVE_INFINITY;
  private nodeRead = false;

  constructor(private readonly source: SourceDefinition) {}

  async run(context: SourceContext): Promise<SourceResult> {
    const { now } = context;
    const started = now();
    const metrics = new Map<CatalogId, MetricResult>();
    const missing = new Map<CatalogId, Unavailable>();
    const result: { -readonly [K in keyof SourceResult]?: SourceResult[K] } = {};

    for (const [catalogId, mapping] of Object.entries(this.source.mappings) as [CatalogId, ObjectsMapping][]) {
      try {
        const value =
          mapping.query === "leader-leases" ? await this.leases(context) : await this.unscheduledPods(context);

        if (value) {
          metrics.set(catalogId, value);
        } else {
          missing.set(catalogId, {
            reason: "not-exposed",
            message: "kube-system has no leader lease of the scheduler or the controller manager.",
          });
        }
      } catch (error) {
        missing.set(catalogId, error instanceof RequestError ? error.unavailable : unreachable(error, now()));
      }
    }

    if (now() - this.lastSlowQuery >= slowQueryMs) {
      this.lastSlowQuery = now();
      result.webhooks = await this.webhooks(context).catch(() => undefined);
      result.apiserverLeases = await this.apiserverLeases(context).catch(() => undefined);
    }

    if (!this.nodeRead) {
      this.nodeRead = true;
      result.node = await this.node(context).catch(() => undefined);
    }

    const time = now();

    return {
      ...result,
      time,
      durationMs: time - started,
      metrics,
      missing,
      ...(metrics.size === 0 && missing.size > 0 ? { unavailable: missing.values().next().value } : {}),
    };
  }

  private async get<T>({ fetch, now, signal }: SourceContext, path: string, accept?: string): Promise<T | undefined> {
    const response = await fetch(path, { accept, signal, timeoutMs: requestTimeoutMs });

    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});

      return undefined;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new RequestError(unavailableFromStatus(this.source, path, response.status, response.statusText, now()));
    }

    return (await response.json()) as T;
  }

  private async leases(context: SourceContext): Promise<MetricResult | undefined> {
    const checks: StatusCheck[] = [];

    for (const name of leaseNames) {
      const lease = await this.get<Lease>(
        context,
        `/apis/coordination.k8s.io/v1/namespaces/kube-system/leases/${name}`,
      );

      if (lease) {
        checks.push(leaseCheck(name, lease, context.now()));
      }
    }

    return checks.length > 0 ? { values: totalOnly(checks.every(({ ok }) => ok) ? 1 : 0), checks } : undefined;
  }

  private async unscheduledPods(context: SourceContext): Promise<MetricResult> {
    const list = await this.get<{ items?: unknown[]; metadata?: { remainingItemCount?: number } }>(
      context,
      `/api/v1/pods?fieldSelector=${encodeURIComponent("status.phase=Pending,spec.nodeName=")}&limit=${unscheduledPodsLimit}`,
      metadataOnly,
    );
    const count = (list?.items?.length ?? 0) + (list?.metadata?.remainingItemCount ?? 0);

    return { values: totalOnly(count) };
  }

  private async webhooks(context: SourceContext) {
    const path = (kind: string) => `/apis/admissionregistration.k8s.io/v1/${kind}?limit=${shownWebhooks}`;
    const [validating, mutating] = await Promise.all([
      this.get<{ items?: WebhookConfiguration[] }>(context, path("validatingwebhookconfigurations")),
      this.get<{ items?: WebhookConfiguration[] }>(context, path("mutatingwebhookconfigurations")),
    ]);

    return webhooksOf(validating?.items ?? [], mutating?.items ?? []);
  }

  private async apiserverLeases(context: SourceContext) {
    const selector = encodeURIComponent("apiserver.kubernetes.io/identity=kube-apiserver");
    const list = await this.get<{ items?: unknown[] }>(
      context,
      `/apis/coordination.k8s.io/v1/namespaces/kube-system/leases?labelSelector=${selector}&limit=50`,
      metadataOnly,
    );

    return list?.items?.length;
  }

  private async node(context: SourceContext): Promise<NodeSignal | null> {
    const list = await this.get<{
      items?: { spec?: { providerID?: string }; metadata?: { labels?: Record<string, string> } }[];
    }>(context, "/api/v1/nodes?limit=1");
    const node = list?.items?.[0];

    return node ? { providerID: node.spec?.providerID, labels: node.metadata?.labels ?? {} } : null;
  }
}
