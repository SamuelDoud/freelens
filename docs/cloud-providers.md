# Cloud providers

The **Control plane** view of a cluster shows the health of its API server,
its storage, its scheduler, its controller manager and its admission
webhooks. What it can show depends on where the cluster runs: an EKS cluster
publishes its control-plane metrics to CloudWatch and through two extra API
paths, a GKE cluster to Cloud Monitoring, an AKS cluster to Azure Monitor, and
every cluster has the API server's own `/metrics`. A **provider** is the code
that knows one of these places: how to recognise a cluster that runs there,
where its metrics are, what they are called, and which permissions read them.

This guide is for whoever adds a provider or corrects one, human or agent.
Paths below are under `packages/core/src/features/control-plane/`. What the
user sees is in [control-plane.md](./control-plane.md).

## Contents

- [How a provider fits in](#how-a-provider-fits-in)
- [The normalized metric catalog](#the-normalized-metric-catalog)
- [The provider interface](#the-provider-interface)
- [Sources](#sources)
- [Detection](#detection)
- [Credentials](#credentials)
- [Adding a provider](#adding-a-provider)
- [Correcting a provider](#correcting-a-provider)
- [Recording fixtures from a real cluster](#recording-fixtures-from-a-real-cluster)
- [Generic Kubernetes](#generic-kubernetes)
- [Amazon EKS](#amazon-eks)
- [Google GKE](#google-gke)
- [Azure AKS (stub)](#azure-aks-stub)
- [Keeping a provider current](#keeping-a-provider-current)
- [Appendix: verification notes](#appendix-verification-notes)

## How a provider fits in

```text
kubeconfig, version, API host ──► detection ──► provider (eks, gke, aks, generic)
                                                  │
                    ┌─────────────────────────────┼──────────────────────────────┐
                    ▼                             ▼                              ▼
         Kubernetes API sources          cloud sources                  Prometheus sources
         (/metrics, /readyz, EKS          (CloudWatch, Cloud              (managed: AMP, GMP,
          metrics paths, Leases,           Monitoring, Azure               Azure; in-cluster:
          pending pods)                    Monitor)                        the cluster's Metrics
                    │                             │                       setting)
                    └──────────────┬──────────────┴──────────────┬───────────────┘
                                   ▼                             ▼
                       mappings to the catalog          "unavailable, because …"
                                   ▼
                  normalized series ──► Control plane page, overview strip, AI tool
```

Everything a provider returns is in the terms of one **catalog** of
normalized metrics. The page, the overview strip and the AI chat's
`control_plane_health` tool read only the catalog, never a provider's own
metric names, so a new provider needs no change to any of them.

A provider never has to supply every metric. For each catalog metric it
either maps it from one of its sources or declares, in `notExposed`, that the
platform does not publish it and why. What the platform does not publish is
left out of the page, the overview strip and the sidebar, and a part of the
page with nothing left is not listed; the AI tool names those metrics in one
line. A metric that is silently missing is a bug, and the contract suite fails
on it, as it does on a metric that is both mapped and in `notExposed`.

Where things run:

- **Main process:** detection, every request, and the engine
  (`main/engine/`): per cluster one monitor with one timer and at most one
  request in flight per source, the live ring buffers, rates, quantiles,
  downsampling and the AI tool's statistics. Kubernetes API sources go
  through the cluster's proxy (`lensFetch`), with the user's own credentials.
- **A worker thread of the main process** (`main/engine/prometheus-worker.ts`):
  the Prometheus text, streamed into it chunk by chunk as it arrives, is
  parsed line by line and reduced to the families some mapping names, summed
  by the mapping's dimensions. A family of tens of thousands of series
  leaves the worker as a few dozen numbers.
- **The cluster frame** (`renderer/`): the page and the AI tool's executor.
  They ask main over the request channels of `common/channels.ts` and get
  downsampled series: at most 300 points per series, with each bucket's
  minimum and maximum kept, and at most 20 series per chart.

The generic provider is the base of every other one. EKS, GKE and AKS
clusters are Kubernetes clusters, so a cloud provider lists the generic
Kubernetes API sources as well as its own, and adds or overrides only what its
platform changes.

## The normalized metric catalog

The catalog lives in `common/catalog.ts`. Each entry has an id, a unit, a
kind, the dimensions it may be split by, the component it belongs to, a title,
one sentence of help, and default thresholds for the health summary.

Kinds:

- `gauge`: a value at a point in time.
- `rate`: per second, computed from a counter.
- `ratio`: a fraction between 0 and 1.
- `quantile`: a latency percentile, in seconds.
- `status`: a set of named checks, each passing or failing.

Dimension values are normalized too:

- `verb`: `GET`, `LIST`, `WATCH`, `POST`, `PUT`, `PATCH`, `DELETE`, `APPLY`.
- `codeClass`: `2xx`, `3xx`, `4xx`, `5xx`, and `429` on its own.
- `queue`: `active`, `backoff`, `unschedulable`, `gated`.
- `result`: `scheduled`, `unschedulable`, `error`.
- `requestKind`: `mutating`, `readOnly`.
- `webhookType`: `mutating`, `validating`.
- `name`, `resource`, `priorityLevel`, `flowSchema`, `operation`: as the
  cluster names them. These come from whoever runs the cluster, so they are
  cluster text, and the AI tool wraps them as such.

A dimension with many values (`name` of a work queue, `resource`) is cut to
its top values by the engine before it leaves the main process, with the rest
summed as `other` where the values add up.

Each entry may carry default thresholds (`warning`, `critical`, higher is
worse) that colour the page's tiles and the sidebar's dot, and decide what the
AI tool calls a notable change. A `standIn` entry is labelled as the stand-in
it is (`scheduler.unscheduledPods`).

### Health

| Id              | Kind   | What it is                                                                 |
| --------------- | ------ | -------------------------------------------------------------------------- |
| `health.readyz` | status | The API server's readiness checks (`/readyz?verbose`)                      |
| `health.livez`  | status | The API server's liveness checks (`/livez?verbose`)                        |
| `health.leases` | status | Whether the scheduler's and controller manager's leader leases are renewed |

### API server

| Id                         | Kind     | Unit  | Dimensions          | Generic derivation                                                                  |
| -------------------------- | -------- | ----- | ------------------- | ----------------------------------------------------------------------------------- |
| `apiserver.requestRate`    | rate     | req/s | `verb`, `codeClass` | `rate(apiserver_request_total)`                                                     |
| `apiserver.errorRatio`     | ratio    |       | `verb`              | 5xx share of `apiserver_request_total`                                              |
| `apiserver.throttleRate`   | rate     | req/s |                     | `rate(apiserver_request_total{code="429"})`                                         |
| `apiserver.latencyP50`     | quantile | s     | `verb`              | 0.5 quantile of `apiserver_request_duration_seconds`, without `WATCH` and `CONNECT` |
| `apiserver.latencyP99`     | quantile | s     | `verb`              | 0.99 quantile of the same                                                           |
| `apiserver.inflight`       | gauge    | req   | `requestKind`       | `apiserver_current_inflight_requests`                                               |
| `apiserver.longRunning`    | gauge    | req   | `verb`              | `apiserver_longrunning_requests` (watches are most of it)                           |
| `apiserver.watchEventRate` | rate     | ev/s  | `resource`          | `rate(apiserver_watch_events_total)`                                                |

`WATCH` and `CONNECT` requests last as long as the client keeps them, so a
latency percentile that includes them says nothing about the API server.

### Flow control (API Priority and Fairness)

| Id                   | Kind     | Unit  | Dimensions                | Generic derivation                                                     |
| -------------------- | -------- | ----- | ------------------------- | ---------------------------------------------------------------------- |
| `apf.inQueue`        | gauge    | req   | `priorityLevel`           | `apiserver_flowcontrol_current_inqueue_requests`                       |
| `apf.rejectedRate`   | rate     | req/s | `priorityLevel`, `reason` | `rate(apiserver_flowcontrol_rejected_requests_total)`                  |
| `apf.waitP99`        | quantile | s     | `priorityLevel`           | 0.99 quantile of `apiserver_flowcontrol_request_wait_duration_seconds` |
| `apf.executingSeats` | gauge    | seats | `priorityLevel`           | `apiserver_flowcontrol_current_executing_seats`                        |
| `apf.seatLimit`      | gauge    | seats | `priorityLevel`           | `apiserver_flowcontrol_nominal_limit_seats`                            |

### Storage (etcd, or what the platform uses instead)

| Id                          | Kind     | Unit    | Dimensions  | Generic derivation                                                            |
| --------------------------- | -------- | ------- | ----------- | ----------------------------------------------------------------------------- |
| `storage.dbSizeBytes`       | gauge    | bytes   |             | `apiserver_storage_size_bytes`                                                |
| `storage.dbInUseBytes`      | gauge    | bytes   |             | not exposed through the API server                                            |
| `storage.dbUsagePercent`    | gauge    | percent |             | not exposed through the API server                                            |
| `storage.objects`           | gauge    | objects | `resource`  | `apiserver_resource_objects`, else the deprecated `apiserver_storage_objects` |
| `storage.requestLatencyP99` | quantile | s       | `operation` | 0.99 quantile of `etcd_request_duration_seconds` (the API server's side)      |
| `etcd.hasLeader`            | gauge    |         |             | etcd's own endpoint only                                                      |
| `etcd.leaderChanges`        | rate     | /h      |             | etcd's own endpoint only                                                      |

Managed platforms do not let anyone reach etcd's own endpoint, and GKE may not
run etcd at all, so `etcd.*` is available only from a Prometheus that scrapes
etcd, on a cluster whose operator runs etcd.

### Scheduler

| Id                            | Kind     | Unit | Dimensions | Generic derivation                                                    |
| ----------------------------- | -------- | ---- | ---------- | --------------------------------------------------------------------- |
| `scheduler.pendingPods`       | gauge    | pods | `queue`    | `scheduler_pending_pods`                                              |
| `scheduler.attemptRate`       | rate     | /s   | `result`   | `rate(scheduler_schedule_attempts_total)`                             |
| `scheduler.attemptLatencyP99` | quantile | s    |            | 0.99 quantile of `scheduler_scheduling_attempt_duration_seconds`      |
| `scheduler.unscheduledPods`   | gauge    | pods |            | Pods with `status.phase=Pending` and no `spec.nodeName`, from the API |

`scheduler.unscheduledPods` is not the scheduler's own queue, but every
cluster can answer it, so it stands in when the scheduler's metrics are out of
reach. The page labels it as the stand-in it is.

### Controller manager

| Id                        | Kind     | Unit  | Dimensions | Generic derivation                                  |
| ------------------------- | -------- | ----- | ---------- | --------------------------------------------------- |
| `kcm.workqueueDepth`      | gauge    | items | `name`     | `workqueue_depth`                                   |
| `kcm.workqueueLatencyP99` | quantile | s     | `name`     | 0.99 quantile of `workqueue_queue_duration_seconds` |
| `kcm.workqueueAddRate`    | rate     | /s    | `name`     | `rate(workqueue_adds_total)`                        |
| `kcm.nodeEvictionRate`    | rate     | /h    | `zone`     | `rate(node_collector_evictions_total)`              |

The API server has work queues of its own and exports `workqueue_*` too. A
mapping for `kcm.*` must read the controller manager's metrics, never the API
server's.

### Admission webhooks

| Id                       | Kind     | Unit  | Dimensions                         | Generic derivation                                                        |
| ------------------------ | -------- | ----- | ---------------------------------- | ------------------------------------------------------------------------- |
| `webhooks.latencyP99`    | quantile | s     | `name`, `webhookType`              | 0.99 quantile of `apiserver_admission_webhook_admission_duration_seconds` |
| `webhooks.requestRate`   | rate     | req/s | `name`, `webhookType`, `rejected`  | `rate(apiserver_admission_webhook_request_total)`                         |
| `webhooks.rejectionRate` | rate     | req/s | `name`, `webhookType`, `errorType` | `rate(apiserver_admission_webhook_rejection_count)`                       |

### Control-plane resources

Only platforms that report the load of the control plane itself fill these.

| Id                                 | Kind  | Unit    |
| ---------------------------------- | ----- | ------- |
| `resources.apiserverCpuPercent`    | gauge | percent |
| `resources.apiserverMemoryPercent` | gauge | percent |
| `resources.etcdCpuPercent`         | gauge | percent |
| `resources.etcdMemoryPercent`      | gauge | percent |

### Adding a catalog metric

A new catalog entry is a change for every provider: each has to map it or
declare why it cannot, and the completeness test fails until they do. Add one
only when it answers a question the page or the AI tool asks, and write its
generic derivation first. A metric that only one platform has belongs in the
catalog only if other platforms could plausibly report the same quantity
(the `resources.*` family is the precedent).

## The provider interface

A provider is an injectable registered under
`controlPlaneProviderInjectionToken`, in the provider's own folder. The
generator of `pnpm build:di` finds it like any other injectable, so there is
no list of providers to edit. The types are in `common/provider.ts`.

```ts
export interface ControlPlaneProvider {
  /** Lowercase, stable: stored in settings and fixtures. "eks", "gke", "aks", "generic". */
  readonly id: string;
  /** "Amazon EKS". */
  readonly name: string;
  /** The short text of the badge: "EKS". */
  readonly badge: string;
  /** Shown as "preview" next to the badge until the provider has been validated on real clusters. */
  readonly preview?: boolean;
  /** The cloud whose credentials the cloud sources use, if any. */
  readonly cloud?: "aws" | "gcp" | "azure";

  /** Recognises a cluster from what Freelens already knows about it; no requests. */
  detect(signals: DetectionSignals): Detection | undefined;

  /**
   * Finds the cluster in the cloud with the credentials tied to it, and proves it is the same
   * cluster by comparing its API endpoint with the kubeconfig's. Only cloud sources need it.
   */
  resolveIdentity?(context: IdentityContext): Promise<CloudIdentity | Unavailable>;

  /** In order of preference: the first available source that maps a metric supplies it. */
  readonly sources: readonly SourceDefinition[];

  /** Catalog metrics this platform does not expose anywhere, and why: the page leaves them out. */
  readonly notExposed: Partial<Record<CatalogId, string>>;

  /** Every Kubernetes RBAC rule and cloud permission any source needs, for the docs and the settings. */
  readonly permissions: readonly PermissionRequirement[];

  /** What the provider can do beyond metrics, each behind its own switch. */
  readonly capabilities?: Partial<ProviderCapabilities>;

  /** The pages the provider was written from; also linked from the page. */
  readonly docs: readonly { readonly title: string; readonly url: string }[];
}
```

```ts
export interface SourceDefinition {
  readonly id: string;
  readonly kind:
    | "k8s-prometheus" // Prometheus text, or another text dump, from a path of the Kubernetes API
    | "k8s-health" // /livez and /readyz
    | "k8s-objects" // Leases, pending pods, webhook configurations
    | "cloudwatch"
    | "gcm-promql" // the PromQL API of Cloud Monitoring
    | "azure-metrics"
    | "prometheus-http"; // a Prometheus-compatible query API: AMP, Azure, in-cluster
  /** "live" sources are sampled while the page is open; "history" sources answer time ranges. */
  readonly role: "live" | "history" | "both";
  /** For `k8s-prometheus`: the API path, and the format of what it returns. */
  readonly path?: string;
  readonly format?: "prometheus" | "apf-csv";
  readonly requires: SourceRequirements; // permissions, minimum version, cloud and feature switch
  readonly mappings: Partial<Record<CatalogId, Mapping>>;
  readonly cost?: CostModel; // what one refresh costs, for the cost guard
  readonly cadence: { readonly liveSeconds?: number; readonly historyRefreshSeconds?: number };
  /** Read only when no earlier source supplies its metrics, as a fallback. */
  readonly fallback?: boolean;
}
```

A `Mapping` says how to get one catalog metric from the source, in one of a
few shapes, so that the engine, not the provider, does the arithmetic:

- `prom`: Prometheus text. `families` lists the metric family's names newest
  first, and the first that the source returns is read. `derive` is `gauge`,
  `rate`, `ratio` (with `numerator`, the label filters of the part) or
  `quantile` (with `quantile`, such as 0.99). `dimensions` maps each catalog
  dimension to a label, or to several labels whose non-empty values are
  joined with dots (`["resource", "group"]` gives `deployments.apps`).
  `filter` keeps only the samples whose labels pass (`in`, `notIn`, or an
  anchored `pattern`), and `aggregate` is `sum` (the default) or `max`.
- `apf-dump`: a column of the API Priority and Fairness dump, as a `gauge` or
  a `rate`.
- `health`: the checks of `/readyz` or `/livez`.
- `objects`: one of the engine's own object queries (`leader-leases`,
  `unscheduled-pods`).
- `promql`: a PromQL template for a query API, with `{{cluster}}`,
  `{{location}}` and `{{window}}` placeholders that the runner fills and
  escapes; `dimensions` maps catalog dimensions to labels of the answer, and
  `total` says how a grouped query's series make the metric's total (`sum`,
  the default, or `max` for a quantile).
- `cloudwatch`: namespace, statistic, `derive` and a list of metrics, each
  with the catalog dimension value it stands for (EKS publishes one metric
  per verb, such as `apiserver_request_duration_seconds_GET_P99`); a metric
  that stands for none is the total. `rate` divides a counter's per-period
  `Sum` by the period, `gauge` keeps the statistic, `ratio` divides the first
  metric by the second. `alternatives` reads only the first of the metrics
  the cluster publishes, for names AWS's documents disagree on; `total` says
  how the parts make a total when no metric is one.
- `azure`: metric name, aggregation and dimension filter.

The engine normalizes dimension values (`common/dimensions.ts`): verbs
upper-case, status codes as classes with `429` on its own, the webhook type
`admit` as `mutating`.

Each kind of source is read by a runner (`main/sources/`), registered under
`sourceRunnerFactoryInjectionToken` with the kind it reads. The engine reads
`k8s-prometheus`, `k8s-health`, `k8s-objects`, `cloudwatch` and
`gcm-promql`; a source whose kind has no runner is reported unavailable, so a
provider can list a source before its runner exists. A new kind of source is
a new runner injectable, nothing else.

A live source's runner answers `run(context)`, a sample. A history source's
runner also answers `history(context, range)`: whole series for a time range
(`HistoryRange`: its bounds and a step of whole minutes, at most a few
hundred points), as `HistoryResult`. The monitor reads a history source when
the page chooses a range, and again only once the source's
`cadence.historyRefreshSeconds` has passed, or its `retryAt` after a failure;
it keeps one range per source. `context.clusterId` names the cluster, which a
cloud runner needs for the credentials tied to it. In Live, a metric only a
history source maps says it is in the history; over a range, a metric no
history source maps says only Live has it.

When a source is unavailable it returns an `Unavailable` with one of these
reasons, which the page and the AI tool turn into words, a `message` with the
specifics, and, where there is one, a `fix` to copy (RBAC YAML or a command,
with what it costs):

| Reason                | Means                                                                                                         | The page offers                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `not-exposed`         | The cluster does not serve it, or only the history (or only Live) has it                                      | Nothing to do; links the provider's docs           |
| `forbidden`           | The Kubernetes API refused it (403)                                                                           | The exact RBAC rule to grant, as YAML to copy      |
| `not-enabled`         | The platform can publish it but the cluster does not                                                          | The command that turns it on, and what it costs    |
| `version`             | The cluster is older than the source needs                                                                    | The version needed                                 |
| `no-credentials`      | No cloud credentials are tied to the cluster                                                                  | Where to choose a profile, project or subscription |
| `credentials-expired` | The tied credentials have expired                                                                             | The command that renews them                       |
| `cloud-denied`        | The cloud refused the call                                                                                    | The permission missing                             |
| `identity-mismatch`   | The cloud cluster found does not have the kubeconfig's endpoint                                               | Nothing is read; the two endpoints                 |
| `switched-off`        | Cloud integration, the provider or the feature is off in the settings, or this version cannot read the source | The switch                                         |
| `unreachable`         | Network error, timeout, or a response past the size limit                                                     | When it is tried again                             |
| `sampling`            | A rate needs a second sample                                                                                  | Nothing; it fills in at the next sample            |

## Sources

### Kubernetes API sources

These go through the cluster's proxy with the user's own credentials, like
every other request of the app, and through the Freelens server when the
cluster uses it. They cost nothing and need only RBAC.

`k8s-prometheus` fetches Prometheus text from a path (`/metrics`, or EKS's
`/apis/metrics.eks.amazonaws.com/v1/ksh/container/metrics`). The engine:

- fetches in the main process and parses in a worker thread, keeping only the
  metric families that some mapping names, so a large `/metrics` never
  reaches the renderer and never blocks the main process's event loop;
- asks for gzip, has one request in flight per source, a timeout of 20
  seconds, and a size limit of 64 MiB of text, beyond which it gives up with
  `unreachable`;
- samples every 15 seconds; a sample that takes more than a third of that
  stretches the interval to three times its duration, and a source that gave
  nothing is tried again after a minute;
- turns counters into rates and histograms into quantiles from the
  difference between two samples, which is why a rate is `sampling` for the
  first interval;
- keeps samples of each API server instance apart. A control plane has
  several API server replicas behind one address, and consecutive requests
  can reach different ones. The engine tells them apart by
  `process_start_time_seconds`, and computes a rate only between two samples
  of the same instance; a counter that goes down is a restart.

A sample from one replica is one replica's view. The page says so on the
rates it computes this way ("one API server of N", where N is the number of
API server identity Leases, `apiserver.kubernetes.io/identity=kube-apiserver`
in `kube-system`, when the user may list them). A cloud source, which sees
every replica, is preferred for history.

`k8s-health` reads `/livez?verbose` and `/readyz?verbose`. The verbose text
is meant for people, so the parser is tolerant: a line it cannot read leaves
the check list and keeps the HTTP status, which is what decides health.

`k8s-objects` answers with ordinary API reads, each bounded:

- the Leases `kube-system/kube-scheduler` and
  `kube-system/kube-controller-manager`: how long ago each was renewed. Two
  GETs at each sample. A lease is renewed when its last renewal is younger
  than twice its duration, or a minute, whichever is longer.
- unscheduled pods: a metadata-only list with the field selector
  `status.phase=Pending,spec.nodeName=` and `limit=500`; the count is the
  length plus `remainingItemCount` when the server gives it. One request at
  each sample, never a watch.
- the webhook configurations (names, failure policy, timeout, side effects,
  to put next to the webhook metrics) and the number of API server identity
  Leases: every five minutes.
- one node (`limit=1`), once, for the weak signals of detection.

The fallback `apf-dump` source reads the API Priority and Fairness dump only
when the API server's `/metrics` lacks the flow-control families.

### Cloud sources

These run in the main process with credentials tied to the cluster (see
[Credentials](#credentials)), only while the page is open or the AI tool asks,
and every call goes through the cost guard, which counts it and refuses it
past the user's limit.

- `cloudwatch`: `ListMetrics` once per session, for the names the cluster
  publishes, then `GetMetricData`, one call for every metric of a refresh; a
  metric two mappings read with the same statistic is requested once.
- `gcm-promql`: the PromQL API of Cloud Monitoring, `query_range` with a
  grouped query for each metric, a few at a time, for the components the
  cluster's `monitoringConfig` turns on.

A cloud runner gets the cluster's cloud from `ClusterClouds.forCluster(clusterId,
purpose)` (`features/cloud/main/cluster-clouds.ts`): the tied target, the
identity the cloud proved, the access through which every call goes, and what
the identity check read of the cluster; or an `Unavailable` to pass on. An AWS
SDK client for a cluster comes from `AwsClusterAccess.client(purpose, key,
create)`, which configures its region, credentials and HTTP layer and puts
every command it sends through the gate; a Google or Azure REST call goes
through `GcpClusterAccess.request` or `AzureClusterAccess.request`. The gate
(`features/cloud/main/cloud-gate.ts`) is the one place that checks the
switches, the read-only list of operations (`features/cloud/common/operations.ts`)
and the cost guard, and logs the call. A new cloud operation is an entry of
that list, with its permission, purposes, cadence and price.

- `azure-metrics`: the Azure Monitor metrics REST API.

### Prometheus sources

`prometheus-http` speaks the Prometheus query API to:

- a managed Prometheus that scrapes the control plane (Amazon Managed Service
  for Prometheus, Azure Monitor managed Prometheus); GKE's managed Prometheus
  is the same API as `gcm-promql`;
- the in-cluster Prometheus that the cluster's **Metrics** setting already
  points at, through the existing Prometheus providers of
  `packages/technical-features/prometheus`. This is how a self-managed cluster
  shows scheduler, controller-manager and etcd metrics, when its Prometheus
  scrapes them.

A Prometheus source's mappings are PromQL templates over the upstream metric
names; the job and label conventions of the common installations
(kube-prometheus-stack names its jobs `apiserver`, `kube-scheduler`,
`kube-controller-manager`, `kube-etcd`) are matched by a label filter the
provider declares, never by a name typed into the page.

## Capabilities beyond metrics

A cloud provider can answer more than metrics about the cluster as a whole.
Each capability is a function of the provider with a fixed result type, so
that the feature that uses it (the Checks page, Upgrade preflight, the
timeline, the AI tools) works for every provider that implements it:

| Capability        | Returns                                                                                                                                                                   | Used by                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `posture`         | the cluster's configuration: endpoint access, logging, secrets encryption, version and its support status, release channel, add-ons and node groups (at node-group level) | posture checks         |
| `upgradeInsights` | the platform's own upgrade findings: deprecated APIs still called, with client and count                                                                                  | Upgrade preflight      |
| `auditLog`        | who wrote an object, from the platform's audit log, for one object and a bounded window                                                                                   | the timeline           |
| `loadBalancers`   | the cloud load balancer behind a Service, Ingress or Gateway, and its targets' health                                                                                     | object details         |
| `volumes`         | the cloud volume behind a PersistentVolume, its state, and volumes left behind                                                                                            | object details, checks |
| `ipCapacity`      | free addresses of the cluster's subnets or pod ranges                                                                                                                     | posture checks         |
| `healthEvents`    | the platform's notices about the cluster: end of support, scheduled upgrades                                                                                              | the timeline           |
| `discovery`       | the clusters the user's credentials can see, to add to the catalog                                                                                                        | Add cluster            |
| `identity`        | which cloud identity a ServiceAccount maps to and whether that identity trusts it                                                                                         | ServiceAccount details |

Capabilities follow the same rules as cloud sources: tied credentials,
read-only operations, the cost guard, nothing until the user opens what needs
it. A capability that reads data billed by volume (`auditLog`) is off by
default even while cloud integration is on, and says what a query will scan
before it runs. Nothing a capability returns is about a single machine:
instance ids that a cloud response carries are counted, not listed.

## Detection

Detection runs when the cluster connects, from what Freelens already holds:
the kubeconfig entry (server URL, context and cluster names, the `exec`
block with its command, arguments and environment), the server's version,
and the API groups of discovery. It sends no request of its own. Each
provider's `detect` returns a `Detection` with a confidence and whatever
identity it can read (region, account or project, cluster name, the profile
the exec plugin uses).

Signals, strongest first:

1. **The user's choice** in Cluster Settings → Cloud, which overrides
   everything.
2. **The kubeconfig's credential plugin.** `aws eks get-token` (or
   `aws-iam-authenticator`), `gke-gcloud-auth-plugin`, `kubelogin` with the
   AKS server id. It also tells which credentials to use.
3. **The API server's host name.** EKS, GKE's DNS endpoint and AKS have
   recognisable domains.
4. **The kubeconfig's names.** An EKS kubeconfig names the cluster by its ARN,
   a GKE one by `gke_<project>_<location>_<cluster>`; both carry the identity.
5. **Discovery.** EKS serves the `metrics.eks.amazonaws.com` group.
6. **The version string.** GKE appends `-gke.N`.
7. **Nodes.** A node's `spec.providerID` (`aws://`, `gce://`, `azure://`) and
   cloud labels. These are weak: a self-managed cluster on EC2 has `aws://`
   nodes and no EKS control plane. Node signals never select a managed
   provider alone; they may mark a generic cluster as running on a cloud, and
   they are read only when the page opens, with one `limit=1` list.

A managed provider is chosen only when at least one control-plane signal
(2 to 6) names it. Each kind of signal has a confidence on its own (the
plugin 90, the host 85, the names 80, discovery 75, the version 70), and each
further signal that agrees adds 2. Two providers that both claim a cluster are
resolved by confidence; a tie selects generic, and the page says which
providers disagreed. Every cluster that no other provider claims gets the
generic provider. `selectProvider` in `common/detection.ts` implements these
rules for every provider; a provider's `detect` only reports what it sees.

Detection also feeds the Catalog's **Distro** column:
`cluster-distribution-detector` asks the providers first, and keeps its own
guess, from the version and the context name, for the distributions that are
not providers (k3s, rke2, OpenShift…).

## Credentials

Cloud integration is on by default, and that is safe only because of these
rules, which every provider follows and the tests enforce:

- **Only credentials tied to the cluster.** A provider uses the credentials
  the kubeconfig's credential plugin uses: the AWS profile, region and role of
  `aws eks get-token`, the gcloud account and configuration of
  `gke-gcloud-auth-plugin`, the az account of `kubelogin`. It reads them from
  the plugin's arguments and environment. It never tries another profile,
  account or project. A cluster whose kubeconfig has no such plugin (a static
  token, a client certificate) gets no cloud calls, and the page says
  `no-credentials` with a pointer to Cluster Settings → Cloud, where the user
  may choose credentials explicitly.
- **Prove it is the same cluster.** Before any metric call, the provider
  looks the cluster up in the cloud and compares its endpoint with the
  kubeconfig's server URL. A mismatch stops every cloud call for the cluster
  (`identity-mismatch`).
- **Read-only.** The cloud clients are wrapped by an allowlist of read
  operations, per provider; anything else throws before it is sent, and a
  test sends every operation a provider uses through the allowlist.
- **No interactive sign-in.** Freelens never opens a browser or starts a
  device flow for a cloud. Expired credentials give `credentials-expired` with
  the command to run (`aws sso login --profile <profile>`,
  `gcloud auth login`, `az login`).
- **Never stored, never sent.** Tokens and keys are held in memory in the
  main process, for their lifetime, and are not written to disk, to logs, to
  the renderer or to any model. The AI tool sees catalog values and source
  states; it does not see account ids, ARNs, profile names or tokens.
- **Tied by the detection.** The credentials follow the provider the
  detection chose and the identity it read from the kubeconfig
  (`detectedCloudOf` and `resolveCloudTarget` in
  `features/cloud/common/target.ts`); a provider chosen in Cluster Settings →
  Cloud reaches the detection as its `choice`. The credentials are tied only
  when the detection's signals include the kubeconfig's own credential
  plugin; credentials named in the settings come next. A cluster whose proxy
  runs on another computer has none tied.

### External credential commands

Many organisations hand out cloud credentials through a command rather than a
file: AWS `credential_process`, `gcloud`, `az`, `kubelogin`, or a corporate
wrapper around them. These commands handle expiry themselves, and Freelens
lets them:

- **The cloud's own chain resolves the credentials.** Freelens reads nothing
  of `~/.aws/config` and `~/.aws/credentials` but their section headers, for
  the profile picker of Cluster Settings → Cloud, nothing of gcloud's or az's
  files, and never copies credentials anywhere. The AWS SDK's `fromIni` provider, given the
  profile, runs `credential_process`, SSO or whatever the profile says. Without
  a profile, the environment's keys and then the default profile are used;
  the instance metadata service never is.
- **The profile is the kubeconfig's.** The provider takes the profile and
  region from the credential plugin's arguments (`--profile`, `--region`) or
  its `env` (`AWS_PROFILE`, `AWS_REGION`, `AWS_DEFAULT_REGION`), and falls
  back to the default profile only when the kubeconfig names none. The plugin
  may run `aws eks get-token` through a wrapper: `aws-vault exec <profile>`,
  granted's `assume <profile> --exec`, `env NAME=value` or `sh -c`
  (`providers/eks/common/eks-token-command.ts` reads them; the wrapper's
  profile comes last). A shell line that does more than run one command, or a
  wrapper it does not read, ties no credentials. The same
  goes for `CLOUDSDK_CONFIG` and `CLOUDSDK_CORE_ACCOUNT` (gcloud) and
  `AZURE_CONFIG_DIR` (az).
- **Expiry belongs to the source.** Credentials are kept in memory only until
  their `Expiration`: an SDK client asks again five minutes before it, and
  at once for credentials that come back already that close to it. Freelens
  adds no cache of its own on top of it, beyond the same rule for the one
  call it signs itself (EC2 `DescribeSubnets`), and lets every client go when
  the cluster disconnects.
- **The user's environment.** Commands run with the environment of the
  user's login shell, which Freelens's shell sync merges into the main
  process at start, so that corporate tools on `PATH` work. Cloud calls wait
  for the shell sync to finish.
- **A timeout, and never a prompt.** A command is given 30 seconds (the
  SDK's process provider has no timeout of its own, so the provider races it)
  and no terminal: one that waits for input fails rather than hangs. gcloud
  and az run with no input at all, and are stopped with their process group
  at the timeout; a `credential_process` that hangs is left to the SDK, which
  gives no way to stop it.
- **Failures are shown, not hidden.** When the command fails, the page and
  the settings show the profile and the command's stderr, cut to a few lines
  and with anything shaped like a key or a token removed, and say when
  Freelens tries again: after a minute, then five, then only when the user
  presses **Try again** in Cluster Settings → Cloud. An identity that does
  not match waits for the user at once.

The tests include a fake `credential_process`
(`features/cloud/main/aws/aws-credentials.test.ts`), run by the real SDK: a
script that prints credentials with an `Expiration` the test sets, a new key
at each run, and fails, hangs or waits for input on demand. They check that
the SDK runs it again near expiry and not before, that short-lived
credentials are asked for again for every call, that a hang ends at the
timeout, that a failure's stderr reaches the page redacted, and that nothing
runs while cloud integration is off.

### Per cloud

- **AWS:** the AWS SDK for JavaScript v3: `fromIni({ profile })` for the
  kubeconfig's profile, region from the plugin, and, when the plugin passes
  `--role-arn`, the same role through STS with those credentials. The SDK
  handles SSO, `credential_process` and static keys. An expired or missing
  SSO session surfaces as a `CredentialsProviderError` or
  `TokenProviderError` whose message names `aws sso login`; match the error's
  `name` and `/aws sso login/`, not the whole message, which differs between
  SDK versions and from the AWS CLI's.
- **Google Cloud:** a token from `gcloud config config-helper --format=json`,
  which gives its expiry, run with the plugin's environment
  (`CLOUDSDK_CONFIG`, `CLOUDSDK_CORE_ACCOUNT`), which is the account
  `gke-gcloud-auth-plugin` uses, and kept until a minute before it expires;
  or, when the plugin is run with `--use_application_default_credentials`,
  `gcloud auth application-default print-access-token`, which gives no
  expiry, so its token is not kept. gcloud next to the plugin is preferred
  to the one on `PATH`. Errors with `invalid_grant`, `invalid_rapt` or "reauth" are
  `credentials-expired`, with `gcloud auth login` (or
  `gcloud auth application-default login`) as the command.
- **Azure:** a token from `az account get-access-token` for the plugin's
  login mode `azurecli`; other `kubelogin` modes are `no-credentials` until
  the provider supports them.

## Adding a provider

A provider is one folder, `features/control-plane/providers/<id>/`:

```text
providers/<id>/
  common/
    <id>-detection.ts        # detect(): pure, no I/O
    <id>-mappings.ts         # the source definitions and mappings: data, not code
    <id>-permissions.ts      # RBAC rules and cloud permissions
    <id>-provider.ts         # the ControlPlaneProvider object
  main/
    <id>-provider.injectable.ts
    <id>-identity.ts         # resolveIdentity(), if the provider has cloud sources
    <id>-credentials.ts      # how to get the tied credentials, if a new cloud
  __fixtures__/
    detection/*.json         # signals → expected provider, identity, conflict, cloud
    normalization/*.json     # which source reads which recorded responses
    k8s/*                    # responses of the provider's Kubernetes API paths
    cloud/*.json             # recorded cloud responses
    expected/*.json          # the normalized values the engine must produce from them
```

The generic provider is the example to follow. Its `generic-mappings.ts`
exports the Kubernetes API sources that the cloud providers list first.

Steps:

1. Read the platform's documentation for control-plane metrics end to end,
   and write down every metric, path, permission and limit with its URL.
   The provider's `docs` lists those URLs.
2. Write `detect()` with the signals the platform gives, using the helpers of
   `common/detection.ts` (`detectionOf`, `optionValue`, `commandName`,
   `serverHost`), and a detection fixture for each kubeconfig shape its
   tools write (the default, a renamed context, an alias, a role assumed by
   the plugin, every partition or sovereign cloud). A fixture is
   `{ "description", "signals", "expected": { "provider", "identity"?,
   "conflict"?, "cloud"? } }`; `identity` is matched as a subset.
3. List the sources, starting from the generic Kubernetes sources, which the
   provider reuses as they are unless the platform changes them.
4. Map every catalog metric, or put it in `notExposed` with the reason. An
   entry of `notExposed` is hidden from the user, so it is only for what no
   setting, permission or credential can change. A metric the platform
   exposes only after the user turns something on is a mapping whose source
   reports `not-enabled`, not an entry of `notExposed`.
5. List every permission in `<id>-permissions.ts`, and add the section of the
   provider to this guide with the same list.
6. If the provider is for a new cloud, add the credential resolver and the
   operation allowlist, following the rules of [Credentials](#credentials).
   If it reads a new kind of source, add its runner (see
   [the provider interface](#the-provider-interface)).
7. Record fixtures from a real cluster ([below](#recording-fixtures-from-a-real-cluster)),
   scrubbed of account ids, ARNs, project ids, host names and addresses
   (`111122223333`, `example-project`, `203.0.113.10`).
8. Run `pnpm build:di` so that the provider is registered, then the tests.
   The first run of a new normalization fixture writes its `expected/` file
   (a Vitest file snapshot); read it, check its values against the platform,
   and commit it with the fixture. A later change that alters the values fails
   until the snapshot is updated with `--update`.

Tests every provider must pass (the shared suite in
`features/control-plane/common/provider-contract.test.ts` runs them over every
registered provider):

- **Completeness:** every catalog id is mapped by a source or listed in
  `notExposed`, every mapping names a catalog id that exists, and every
  mapping is of a shape its source's kind reads.
- **Detection:** each detection fixture gives its expected provider and
  identity through the shared precedence rules, so a fixture another
  provider claims more strongly fails.
- **Normalization:** each `normalization/*.json` fixture, run through the
  source's runner and the engine with the provider's mappings, gives the
  values of its `expected/*.json`.
- **Read-only:** every cloud permission of the provider is a read (`Get`,
  `List`, `Describe`, `Query`, a viewer or reader role, or assuming the
  kubeconfig's role).
- **Documented:** every permission of `permissions`, and every permission a
  source requires, appears in this guide's section of the provider (the
  generic ones in the generic section), so that the guide and the code cannot
  drift.
- **No secrets in output:** the AI tool's text for every detection fixture of
  the provider contains none of its account ids, project ids, ARNs or
  profile names.

## Correcting a provider

A provider goes wrong in a few known ways. For each, the fix is in data, and
a fixture proves it:

- **A metric is renamed or added by the platform.** Change the mapping, add a
  fixture with the new name, and keep the old name as a second mapping when
  older clusters still publish it (the source takes the first that exists).
- **A metric is missing from the page but the platform has it.** The
  provider's `notExposed` is out of date.
- **A metric shows as unavailable but the platform has it.** Look at the
  reason the page gives. `forbidden` or `cloud-denied` means the permission
  list is wrong or incomplete; `not-exposed` means the source lacks the
  metric family the mapping names.
- **Numbers disagree with the platform's own console.** Compare the same
  window. Common causes: a CloudWatch statistic that is a sum per period read
  as a rate (divide by the period), a percentile averaged across replicas, a
  rate computed across two API server replicas, a counter reset.
- **Detection picks the wrong provider.** Add the kubeconfig that fooled it
  as a fixture of the provider it should be, then adjust the confidence or
  the signal.
- **A documented fact changed** (a version floor, a price, a permission).
  Change the code and this guide in the same change, and update the
  verification note of the appendix.

## Recording fixtures from a real cluster

Fixtures are the responses of a real cluster, cut down and scrubbed. For a
Kubernetes API source:

1. Read the path twice, a known interval apart, with the credentials you
   would use in the app: `kubectl get --raw /metrics > 1.prom`, wait 15
   seconds, `kubectl get --raw /metrics > 2.prom`. Read-only, and nothing
   leaves your machine.
2. Keep only the families the provider's mappings name, with their `# HELP`
   and `# TYPE` lines, and `process_start_time_seconds`. Cut the families with
   tens of thousands of series (`apiserver_request_duration_seconds`,
   `etcd_request_duration_seconds`) to a few resources. Keep the files to a
   few hundred kilobytes.
3. Replace account ids, ARNs, project ids, host names and addresses with the
   documentation values (`111122223333`, `example-project`, `203.0.113.10`).
   Webhook, resource and priority-level names are cluster text: keep the ones
   of public software, replace the others.
4. Add a `normalization/*.json` naming the source, the files and the interval,
   run the contract suite, and check the written `expected/` values against
   `kubectl get --raw` read by hand for a few metrics.

To correct a provider, compare the page with the platform's own console for
the same window, and turn what disagrees into a fixture.

## Generic Kubernetes

The provider of every cluster that no other provider claims, and the base of
the others.

**Sources:**

| Source      | Kind             | Role | What                                                                                                       |
| ----------- | ---------------- | ---- | ---------------------------------------------------------------------------------------------------------- |
| `apiserver` | `k8s-prometheus` | live | `GET /metrics`                                                                                             |
| `health`    | `k8s-health`     | live | `GET /livez?verbose`, `GET /readyz?verbose`                                                                |
| `objects`   | `k8s-objects`    | live | leader Leases, unscheduled pods, webhook configurations, one node                                          |
| `apf-dump`  | `k8s-prometheus` | live | `GET /debug/api_priority_and_fairness/dump_priority_levels` (CSV), only when `/metrics` lacks flow control |

A `prometheus-http` source for the Prometheus that the cluster's **Metrics**
setting points at, which would add history and the scheduler's,
controller manager's and etcd's metrics where that Prometheus scrapes them,
is not part of the provider yet; see [Prometheus sources](#prometheus-sources).

**What the API server alone gives:** every `apiserver.*`, `apf.*` and
`webhooks.*` metric, `storage.dbSizeBytes` (from 1.28),
`storage.objects` and `storage.requestLatencyP99`. The API server does not
carry the scheduler's or controller manager's metrics.

**The scheduler and controller manager** serve their metrics on ports 10259
and 10257 of their own hosts, and kubeadm binds both to `127.0.0.1`, so the
API server's proxy cannot reach them. Without a Prometheus that scrapes them,
the provider shows `scheduler.unscheduledPods` and `health.leases`, and the
rest is in its `notExposed` with that explanation, which leaves the
controller manager's page out of the sidebar. etcd's own metrics
(`listen-metrics-urls`, `127.0.0.1:2381` on kubeadm) are the same.

**Metric names that changed upstream:**

- `apiserver_storage_size_bytes` (label `storage_cluster_id`) from 1.28;
  before it `apiserver_storage_db_total_size_in_bytes` (1.26 and 1.27) and
  `etcd_db_total_size_in_bytes` (earlier). Map all three, newest first.
- `apiserver_storage_objects` is deprecated in favour of
  `apiserver_resource_objects` (labels `group`, `resource`). Map both.
- `scheduler_pod_scheduling_duration_seconds` gave way to
  `scheduler_pod_scheduling_sli_duration_seconds`.

**RBAC:** the built-in ClusterRole `system:monitoring` allows `/metrics`,
`/livez`, `/readyz`, `/healthz` and their per-check paths. A user who lacks
it can be given this role, which also covers the Leases, unscheduled pods,
webhook configurations and the one node the provider reads. The page offers
the same YAML, with a binding to fill in, where the API server refused a
read:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: freelens-control-plane-viewer
rules:
  - nonResourceURLs: ["/metrics", "/livez", "/readyz", "/livez/*", "/readyz/*"]
    verbs: ["get"]
  - nonResourceURLs: ["/debug/api_priority_and_fairness/*"]
    verbs: ["get"]
  - apiGroups: ["coordination.k8s.io"]
    resources: ["leases"]
    verbs: ["get", "list"]
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["list"]
  - apiGroups: ["admissionregistration.k8s.io"]
    resources: ["validatingwebhookconfigurations", "mutatingwebhookconfigurations"]
    verbs: ["list"]
  - apiGroups: [""]
    resources: ["nodes"]
    verbs: ["list"]
```

`/livez` and `/readyz` themselves are open to everyone through
`system:public-info-viewer`; their per-check paths are not.

**Docs:**

- [Metrics for Kubernetes system components](https://kubernetes.io/docs/concepts/cluster-administration/system-metrics/)
- [Kubernetes metrics reference](https://kubernetes.io/docs/reference/instrumentation/metrics/)
- [Kubernetes API health endpoints](https://kubernetes.io/docs/reference/using-api/health-checks/)
- [API Priority and Fairness: debugging](https://kubernetes.io/docs/reference/debug-cluster/flow-control/)
- [Default roles (`system:monitoring`)](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
- [Ports and protocols](https://kubernetes.io/docs/reference/networking/ports-and-protocols/)
- [etcd monitoring](https://etcd.io/docs/v3.5/op-guide/monitoring/)

## Amazon EKS

The provider detects EKS and reads the generic Kubernetes API sources, the
`ksh` and `kcm` paths, and CloudWatch after the identity check below. AMP is
the specification of a source not read yet. The badge says "preview".

**Detection:**

| Signal            | EKS shape                                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Credential plugin | `command: aws`, args `--region <r> eks get-token --cluster-name <name> [--role-arn <arn>]`; or `aws-iam-authenticator token`; either inside `aws-vault exec`, `assume --exec`, `env` or `sh -c`                                                                     |
| API host          | `*.<region>.eks.amazonaws.com`; IPv6 `*.<region>.api.aws` and `*.<region>.eks.global.api.aws`; China `*.<region>.amazonwebservices.com.cn` and `*.<region>.api.amazonwebservices.com.cn`. The label before the region varies (`yl4`, `gr7`, `sk1`): never match it. |
| Names             | `aws eks update-kubeconfig` names the context, cluster and user `arn:<partition>:eks:<region>:<account>:cluster/<name>` unless `--alias` is given                                                                                                                   |
| Discovery         | the APIService `v1.metrics.eks.amazonaws.com` (1.28 and later)                                                                                                                                                                                                      |
| Nodes (weak)      | `providerID` `aws:///<zone>/<instance-id>`; label `eks.amazonaws.com/nodegroup`; Fargate nodes named `fargate-ip-…`; hybrid nodes `eks-hybrid:///…`                                                                                                                 |

The region and cluster name come from the plugin's arguments or the ARN; the
account and partition from the ARN, the kubeconfig's or the one DescribeCluster
returns.

**Identity check:** `eks:DescribeCluster` with the name and region, and
`cluster.endpoint` must equal the kubeconfig's server URL. The same call
returns `platformVersion`, `health.issues` and `logging`, which the posture
checks read.

**Sources:**

| Source                           | Kind              | Role    | Needs                                                                 |
| -------------------------------- | ----------------- | ------- | --------------------------------------------------------------------- |
| `apiserver`, `health`, `objects` | as generic        | live    | RBAC                                                                  |
| `ksh`                            | `k8s-prometheus`  | live    | `GET /apis/metrics.eks.amazonaws.com/v1/ksh/container/metrics`; 1.28+ |
| `kcm`                            | `k8s-prometheus`  | live    | `GET /apis/metrics.eks.amazonaws.com/v1/kcm/container/metrics`; 1.28+ |
| `cloudwatch`                     | `cloudwatch`      | history | namespace `AWS/EKS`, dimension `ClusterName`; 1.28+; tied credentials |
| `amp`                            | `prometheus-http` | both    | a managed scraper whose source is the cluster; tied credentials       |

The `ksh` and `kcm` paths give the scheduler and controller manager metrics
without any cloud credentials: `scheduler_pending_pods`,
`scheduler_schedule_attempts_total`, `scheduler_scheduling_attempt_duration_seconds`,
`scheduler_pod_scheduling_sli_duration_seconds`,
`scheduler_preemption_attempts_total`, and `workqueue_depth`,
`workqueue_adds_total`, `workqueue_queue_duration_seconds`,
`workqueue_work_duration_seconds`. The scheduler's `kube_pod_resource_request`
and `kube_pod_resource_limit` are on a separate path,
`…/ksh/container/resourcemetrics`, because of their size; the provider does
not read it. A webhook that blocks the creation of the APIService
`v1.metrics.eks.amazonaws.com` makes both paths unavailable.

**CloudWatch metrics** (namespace `AWS/EKS`, period 60 seconds, free for 1.28
and later). The statistic is part of the mapping:

| Catalog                                   | CloudWatch metric                                                                                               | Statistic |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| `apiserver.requestRate`                   | `apiserver_request_total`                                                                                       | Sum       |
| `apiserver.requestRate` by `codeClass`    | `apiserver_request_total_4XX`, `_5XX`, `_429`                                                                   | Sum       |
| `apiserver.latencyP99` by `verb`          | `apiserver_request_duration_seconds_GET_P99`, `_LIST_P99`, `_POST_P99`, `_PUT_P99`, `_PATCH_P99`, `_DELETE_P99` | Average   |
| `apiserver.inflight` by `requestKind`     | `apiserver_current_inflight_requests_MUTATING`, `_READONLY`                                                     | Sum       |
| `apf.executingSeats`                      | `apiserver_flowcontrol_current_executing_seats`                                                                 | Sum       |
| `scheduler.attemptRate` by `result`       | `scheduler_schedule_attempts_SCHEDULED`, `_UNSCHEDULABLE`, `_ERROR` (and `scheduler_schedule_attempts_total`)   | Sum       |
| `scheduler.pendingPods` by `queue`        | `scheduler_pending_pods_ACTIVEQ`, `_BACKOFF`, `_UNSCHEDULABLE`, `_GATED` (and `scheduler_pending_pods`)         | Sum       |
| `webhooks.requestRate` by `webhookType`   | `apiserver_admission_webhook_request_total_ADMIT` (mutating), `_VALIDATING`                                     | Sum       |
| `webhooks.rejectionRate` by `webhookType` | `apiserver_admission_webhook_rejection_count_ADMIT`, `_VALIDATING`                                              | Sum       |
| `webhooks.latencyP99` by `webhookType`    | `apiserver_admission_webhook_admission_duration_seconds_ADMIT_P99`, `_VALIDATING_P99`                           | Average   |
| `storage.dbSizeBytes`                     | `etcd_mvcc_db_total_size_in_bytes`, or `apiserver_storage_size_bytes`                                           | Maximum   |
| `storage.dbInUseBytes`                    | `etcd_mvcc_db_total_size_in_use_in_bytes`                                                                       | Maximum   |

Two things to know when mapping these:

- AWS's documents disagree on the name of the database size metric, so the
  provider asks `ListMetrics` for the cluster once per session and maps
  whichever name exists.
- A `Sum` of a counter metric over 60 seconds is read as the count in that
  minute, so the rate is the sum divided by the period. Check this against
  the API server's own counter on a real cluster, times the number of API
  servers, and record the result in the fixture.

CloudWatch has no P50 and no per-name webhook or per-priority-level split;
those come from the API server's `/metrics` while the page is open.

**Cost:** `GetMetricData` is billed per metric requested, not per call or per
data point; the vended metrics themselves are free. A refresh of every
mapping above is one call. The provider reads CloudWatch when the page opens,
when the time range changes and at most every five minutes while it stays
open; live values come from the free Kubernetes API sources. One call takes
up to 500 queries; the API's default quota is 500 calls a second per region,
far above what the provider sends. The cost guard estimates each call from the
metrics it requests before it is sent, and counts it after.

**Managed Prometheus (AMP):** `aps:ListScrapers` filtered by the cluster's
ARN as `sourceArn` finds a scraper and its workspace
(`destination.ampConfiguration.workspaceArn`). Queries go to
`https://aps-workspaces.<region>.amazonaws.com/workspaces/<id>/api/v1/query_range`,
signed with SigV4 for the service `aps`. The provider sends
`max_samples_processed_error_threshold` so that a query that would process
too much is refused, and AMP does not charge for a refused query. Scraper,
workspace and cluster are in the same region.

**Permissions:**

Kubernetes, besides the generic role:

```yaml
- apiGroups: ["metrics.eks.amazonaws.com"]
  resources: ["kcm/metrics", "ksh/metrics"]
  verbs: ["get"]
```

AWS IAM, all read-only:

| Action                     | For                                                 |
| -------------------------- | --------------------------------------------------- |
| `eks:DescribeCluster`      | the identity check, platform version, health issues |
| `cloudwatch:GetMetricData` | history                                             |
| `cloudwatch:ListMetrics`   | which metric names the cluster publishes            |
| `aps:ListScrapers`         | finding the cluster's managed Prometheus            |
| `aps:DescribeWorkspace`    | the workspace's query endpoint                      |
| `aps:QueryMetrics`         | managed Prometheus queries                          |
| `sts:AssumeRole`           | only when the kubeconfig's plugin assumes a role    |

`cloudwatch:GetMetricData` and `cloudwatch:ListMetrics` take `"Resource": "*"`.

**Capabilities beyond metrics:**

| Capability        | Operations                                                                                                                                                                                                                                                                                                  | IAM (all read)                                                                                                                                                                                                                                                       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `posture`         | `DescribeCluster`, `DescribeClusterVersions`; `ListAddons`, `DescribeAddon`, `DescribeAddonVersions`; `ListNodegroups`, `DescribeNodegroup`                                                                                                                                                                 | `eks:DescribeCluster`, `eks:DescribeClusterVersions`, `eks:ListAddons`, `eks:DescribeAddon`, `eks:DescribeAddonVersions`, `eks:ListNodegroups`, `eks:DescribeNodegroup`                                                                                              | `resourcesVpcConfig.endpointPublicAccess`, `publicAccessCidrs` (default `0.0.0.0/0`), `logging.clusterLogging`, `encryptionConfig`, `upgradePolicy.supportType` (`EXTENDED` is billed at a higher hourly rate than `STANDARD`), `accessConfig.authenticationMode`, `health.issues`; add-on `status` and `health.issues` and newer compatible versions; node group `releaseVersion`, `amiType`, `health.issues` (whose `resourceIds` may name instances: count them, never list them)                                      |
| `upgradeInsights` | `ListInsights`, `DescribeInsight`                                                                                                                                                                                                                                                                           | `eks:ListInsights`, `eks:DescribeInsight`                                                                                                                                                                                                                            | categories `UPGRADE_READINESS`, `MISCONFIGURATION`, `ROLLBACK_READINESS`; status `PASSING`, `WARNING`, `ERROR`, `UNKNOWN`; deprecated API callers in `deprecationDetails[].clientStats[]` (user agent, requests in 30 days, last request). EKS refreshes insights daily. `eks:StartInsightsRefresh` is a write and is never called.                                                                                                                                                                                       |
| `auditLog`        | CloudWatch Logs `StartQuery`, `GetQueryResults`, `StopQuery` on `/aws/eks/<cluster>/cluster`, streams `kube-apiserver-audit-*`                                                                                                                                                                              | `logs:StartQuery`, `logs:GetQueryResults`, `logs:StopQuery`, `logs:DescribeLogGroups`                                                                                                                                                                                | needs the cluster's `audit` log type on (off by default). Logs Insights bills per GB scanned, so a query names one object, a window of at most a day by default, and shows its estimated scan before it runs; start time is in seconds, a query string at most 10,000 characters, and the account has a limit of concurrent queries shared with its dashboards                                                                                                                                                            |
| `loadBalancers`   | ELBv2 `DescribeTargetGroups` (at most 20 ARNs a call), `DescribeLoadBalancers` (at most 20), `DescribeTargetHealth` (one target group), `DescribeListeners`, `DescribeTags` (at most 20); Classic `DescribeLoadBalancers`, `DescribeInstanceHealth`, `DescribeTags`; Query API calls, without an SDK client | `elasticloadbalancing:DescribeLoadBalancers`, `elasticloadbalancing:DescribeTargetGroups`, `elasticloadbalancing:DescribeTargetHealth`, `elasticloadbalancing:DescribeListeners`, `elasticloadbalancing:DescribeTags`, `elasticloadbalancing:DescribeInstanceHealth` | the target groups come from the AWS Load Balancer Controller's TargetGroupBindings; an in-tree load balancer is named `a` and the Service's UID without dashes, cut to 32; one found by name must be tagged `kubernetes.io/cluster/<name>` or `elbv2.k8s.aws/cluster`. Target states `initial`, `healthy`, `unhealthy`, `unhealthy.draining`, `unused`, `draining`, `unavailable`, with reason codes such as `Target.Timeout`. Code in `features/load-balancers/main/aws-elb.ts`; see [Load balancers](load-balancers.md) |
| `volumes`         | `ec2:DescribeVolumes`, paginated, by volume id (the CSI `volumeHandle`)                                                                                                                                                                                                                                     | `ec2:DescribeVolumes`                                                                                                                                                                                                                                                | candidates left behind: `status=available` with `ebs.csi.aws.com/cluster=true`, tied to the cluster by the PV name, as the cluster-name tag is optional                                                                                                                                                                                                                                                                                                                                                                   |
| `ipCapacity`      | `ec2:DescribeSubnets` for `resourcesVpcConfig.subnetIds`                                                                                                                                                                                                                                                    | `ec2:DescribeSubnets`                                                                                                                                                                                                                                                | `AvailableIpAddressCount`; IPv6 subnets have no such count                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `identity`        | `ListPodIdentityAssociations`, `DescribePodIdentityAssociation`; `ListAccessEntries`, `DescribeAccessEntry`, `ListAssociatedAccessPolicies`; IAM `GetRole`, `ListOpenIDConnectProviders`                                                                                                                    | `eks:ListPodIdentityAssociations`, `eks:DescribePodIdentityAssociation`, `eks:ListAccessEntries`, `eks:DescribeAccessEntry`, `eks:ListAssociatedAccessPolicies`, `iam:GetRole`, `iam:ListOpenIDConnectProviders`                                                     | IRSA: the ServiceAccount's `eks.amazonaws.com/role-arn` role must trust `oidc-provider/<issuer>` (from `identity.oidc.issuer`) with `sts:AssumeRoleWithWebIdentity` and a `<issuer>:sub` condition matching `system:serviceaccount:<ns>:<sa>`                                                                                                                                                                                                                                                                             |
| `healthEvents`    | AWS Health `DescribeEvents` (`services: ["EKS"]`), `DescribeAffectedEntities`                                                                                                                                                                                                                               | `health:DescribeEvents`, `health:DescribeAffectedEntities`                                                                                                                                                                                                           | the Health API needs a Business, Enterprise On-Ramp or Enterprise support plan; without one it answers `SubscriptionRequiredException`, which is `not-exposed` with that reason, never an error                                                                                                                                                                                                                                                                                                                           |
| `discovery`       | `ListClusters` per region; `account:ListRegions` or `ec2:DescribeRegions` for the regions                                                                                                                                                                                                                   | `eks:ListClusters`, `account:ListRegions`                                                                                                                                                                                                                            | per profile the user picks; never across profiles on its own                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**Endpoints:** EKS at `eks.<region>.amazonaws.com` (also `.api.aws`),
CloudWatch at `monitoring.<region>.amazonaws.com`, in the partitions `aws`,
`aws-us-gov` and `aws-cn`. The SDK picks the endpoint from the region; the
provider passes the partition it read from the ARN.

**Docs:**

- [Fetch control plane raw metrics in Prometheus format](https://docs.aws.amazon.com/eks/latest/userguide/view-raw-metrics.html)
- [Monitor cluster data with Amazon CloudWatch](https://docs.aws.amazon.com/eks/latest/userguide/cloudwatch.html)
- [Observability dashboard](https://docs.aws.amazon.com/eks/latest/userguide/observability-dashboard.html)
- [Control plane logs](https://docs.aws.amazon.com/eks/latest/userguide/control-plane-logs.html)
- [Cluster API server endpoint](https://docs.aws.amazon.com/eks/latest/userguide/cluster-endpoint.html)
- [`aws eks update-kubeconfig`](https://docs.aws.amazon.com/cli/latest/reference/eks/update-kubeconfig.html)
- [`DescribeCluster`](https://docs.aws.amazon.com/eks/latest/APIReference/API_DescribeCluster.html)
- [`GetMetricData`](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_GetMetricData.html)
- [CloudWatch service quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html)
- [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/)
- [AMP managed collectors](https://docs.aws.amazon.com/prometheus/latest/userguide/AMP-collector-how-to.html)
- [AMP `ListScrapers`](https://docs.aws.amazon.com/prometheus/latest/APIReference/API_ListScrapers.html)
- [AMP `QueryMetrics`](https://docs.aws.amazon.com/prometheus/latest/userguide/AMP-APIReference-QueryMetrics.html)
- [Actions for CloudWatch](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatch.html)
- [Actions for AMP](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonmanagedserviceforprometheus.html)
- [Credentials in the SDK for JavaScript v3](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html)
- [Cluster insights](https://docs.aws.amazon.com/eks/latest/userguide/cluster-insights.html)
- [`ListInsights`](https://docs.aws.amazon.com/eks/latest/APIReference/API_ListInsights.html)
- [`Cluster` data type](https://docs.aws.amazon.com/eks/latest/APIReference/API_Cluster.html)
- [`DescribeAddonVersions`](https://docs.aws.amazon.com/eks/latest/APIReference/API_DescribeAddonVersions.html)
- [`Nodegroup` data type](https://docs.aws.amazon.com/eks/latest/APIReference/API_Nodegroup.html)
- [`ListPodIdentityAssociations`](https://docs.aws.amazon.com/eks/latest/APIReference/API_ListPodIdentityAssociations.html)
- [IAM roles for service accounts](https://docs.aws.amazon.com/eks/latest/userguide/associate-service-account-role.html)
- [Logs Insights `StartQuery`](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_StartQuery.html)
- [CloudWatch Logs quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/cloudwatch_limits_cwl.html)
- [ELBv2 `DescribeTargetHealth`](https://docs.aws.amazon.com/elasticloadbalancing/latest/APIReference/API_DescribeTargetHealth.html)
- [AWS Load Balancer Controller annotations](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/guide/ingress/annotations/)
- [EBS CSI driver tagging](https://github.com/kubernetes-sigs/aws-ebs-csi-driver/blob/master/docs/tagging.md)
- [AWS Health API](https://docs.aws.amazon.com/health/latest/ug/health-api.html)
- [Actions for Amazon EKS](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonelastickubernetesservice.html)
- [Amazon EKS pricing](https://aws.amazon.com/eks/pricing/)

## Google GKE

The provider detects GKE and reads the generic Kubernetes API sources. Cloud
Monitoring and the identity check below are the specification of the rest of
the provider; the metrics only they give are in its `notExposed`, saying that
Freelens does not read them yet, and the badge says "preview".

**Detection:**

| Signal            | GKE shape                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Credential plugin | `command: gke-gcloud-auth-plugin`, `provideClusterInfo: true`; optional `--use_application_default_credentials` |
| API host          | an IP address (the default), or a DNS endpoint under `gke.goog`                                                 |
| Names             | `gcloud container clusters get-credentials` names the context `gke_<project>_<location>_<cluster>`              |
| Version           | `X.Y.Z-gke.N`                                                                                                   |
| Nodes (weak)      | `providerID` `gce://<project>/<zone>/<instance>`; label `cloud.google.com/gke-nodepool`                         |

An IP address as the API host says nothing alone; the plugin, the context
name or the version must name GKE. Autopilot has no reliable node marker:
`autopilot.enabled` of the cluster resource tells it, after the identity
check.

**Identity check:** `GET https://container.googleapis.com/v1/projects/<project>/locations/<location>/clusters/<cluster>`
(permission `container.clusters.get`); its `endpoint`, or its DNS endpoint
(`controlPlaneEndpointsConfig.dnsEndpointConfig`), must match the kubeconfig's
server. When the context was renamed and the identity is unknown, the provider
lists the clusters of the project the node `providerID` names
(`locations/-`) and matches the endpoint; it does not search other projects.
The same resource returns `monitoringConfig.componentConfig.enableComponents`,
which says whether control-plane metrics are on.

**Sources:**

| Source                           | Kind         | Role | Needs                                                             |
| -------------------------------- | ------------ | ---- | ----------------------------------------------------------------- |
| `apiserver`, `health`, `objects` | as generic   | live | RBAC                                                              |
| `gcm`                            | `gcm-promql` | both | control-plane metrics turned on for the cluster; tied credentials |

GKE has no path like EKS's for the scheduler or controller manager: their
metrics are only in Cloud Monitoring.

**Control-plane metrics in Cloud Monitoring.** They are off until turned on:

```sh
gcloud container clusters update <cluster> --location=<location> \
  --monitoring=SYSTEM,API_SERVER,SCHEDULER,CONTROLLER_MANAGER
```

The REST resource spells the same components `APISERVER`, `SCHEDULER`,
`CONTROLLER_MANAGER` in `enableComponents`; the provider reads them to tell
`not-enabled` from `not-exposed`. Each Prometheus metric is stored as
`prometheus.googleapis.com/<name>/<kind>` on the resource `prometheus_target`
(labels `project_id`, `location`, `cluster`, `namespace`, `job`, `instance`),
and its name is otherwise the upstream name. They are billed as Managed
Service for Prometheus samples to whoever owns the project; Freelens only
reads them, and tells the user what turning them on costs before showing the
command.

What GKE exports, by component (each metric with its own minimum GKE version,
which the provider keeps in its mappings):

- API server: `apiserver_request_total`, `apiserver_request_duration_seconds`,
  `apiserver_current_inflight_requests`, `apiserver_longrunning_requests`,
  `apiserver_flowcontrol_current_executing_seats`,
  `apiserver_flowcontrol_current_inqueue_requests`,
  `apiserver_flowcontrol_nominal_limit_seats`,
  `apiserver_flowcontrol_rejected_requests_total`,
  `apiserver_flowcontrol_request_wait_duration_seconds`,
  `apiserver_admission_webhook_admission_duration_seconds`,
  `apiserver_admission_controller_admission_duration_seconds`,
  `apiserver_admission_step_admission_duration_seconds`,
  `apiserver_storage_objects`, `apiserver_storage_size_bytes`,
  `apiserver_watch_events_total`, `apiserver_response_sizes`, and more.
- Scheduler: `scheduler_pending_pods`, `scheduler_schedule_attempts_total`,
  `scheduler_scheduling_attempt_duration_seconds`,
  `scheduler_pod_scheduling_sli_duration_seconds`,
  `scheduler_preemption_attempts_total`, `scheduler_preemption_victims`.
- Controller manager: `node_collector_evictions_total` only.

Not in GKE's export: any `etcd_*` metric, `etcd_request_duration_seconds`,
`apiserver_admission_webhook_request_total`,
`apiserver_admission_webhook_rejection_count` and `workqueue_*`. The API
server's own `/metrics` still has the webhook counts and the storage latency,
so those come from the `apiserver` source while the page is open.
`kcm.workqueue*` is `not-exposed` on GKE, and so is `etcd.*`: GKE's cluster
state may be stored in etcd or in Spanner.

**Queries** go to the PromQL API:

```text
GET https://monitoring.googleapis.com/v1/projects/<project>/location/global/prometheus/api/v1/query_range
    ?query=…&start=…&end=…&step=…
```

with the upstream names and the resource labels as PromQL labels, for
example `sum by (code) (rate(apiserver_request_total{cluster="<c>",location="<l>"}[5m]))`.
`<project>` is the cluster's project, or the scoping project of a metrics
scope that includes it. Every query is grouped (`sum by`), because
`apiserver_request_total` and `apiserver_request_duration_seconds` have very
high cardinality and reading is billed by the number of time series returned.
`group by (instance)` gives one series per control-plane replica, which the
view uses to show replicas.

**Cost:** the Monitoring API bills reads by the number of time series
returned, with a monthly free allowance per billing account; a response is
limited to 200 MB. A grouped query returns a handful of series, so a refresh
of every mapping costs a few dozen series.

**Permissions:**

| Permission or role                                         | For                                                |
| ---------------------------------------------------------- | -------------------------------------------------- |
| `container.clusters.get` (`roles/container.clusterViewer`) | the identity check, which components are on        |
| `container.clusters.list`                                  | finding a renamed context's cluster in its project |
| `monitoring.timeSeries.list` (`roles/monitoring.viewer`)   | the PromQL API                                     |

The OAuth scope `https://www.googleapis.com/auth/monitoring.read` (or
`cloud-platform`, which `gcloud auth print-access-token` gives) covers the
reads. A user's Application Default Credentials may need a quota project
(`gcloud auth application-default set-quota-project`), which the provider
reports as `cloud-denied` with that command.

**Capabilities beyond metrics:**

| Capability        | Operations                                                                                                                                                                    | Permissions (all read)                                                                                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `posture`         | `clusters.get`, `clusters:fetchClusterUpgradeInfo`, `locations.getServerConfig`, `nodePools.list`                                                                             | `container.clusters.get`                                                                                | `controlPlaneEndpointsConfig.ipEndpointsConfig` (public endpoint, authorized networks; the older `masterAuthorizedNetworksConfig` and most of `privateClusterConfig` are deprecated, read them only as a fallback), `databaseEncryption`, `loggingConfig` and `monitoringConfig` components, `releaseChannel.channel`, `currentMasterVersion`, `autopilot.enabled`, `workloadIdentityConfig`; `fetchClusterUpgradeInfo` gives the end of standard and extended support, the auto-upgrade status and why it is paused; the Extended channel is billed extra in its extended period |
| `upgradeInsights` | Recommender `projects.locations.insightTypes.insights.list` for `google.container.DiagnosisInsight`, at the cluster's exact location                                          | `recommender.containerDiagnosisInsights.list` (`roles/recommender.containerDiagnosisViewer`)            | subtypes `DEPRECATION_K8S_<minor>_API` and others; callers in `apiDeprecationInsight[].deprecatedClientStats` over 30 days; the read quota is low on the free support tier, so the provider reads it once per preflight                                                                                                                                                                                                                                                                                                                                                           |
| `auditLog`        | Logging `entries:list` on `cloudaudit.googleapis.com%2Factivity`, resource `k8s_cluster`                                                                                      | `logging.logEntries.list` (`roles/logging.viewer`)                                                      | Admin Activity is always on and holds the writes (`protoPayload.methodName` such as `io.k8s.apps.v1.deployments.patch`, `authenticationInfo.principalEmail`); reads are in Data Access, off by default; Secrets and ConfigMaps at metadata level only. `entries:list` has a per-project and per-user quota per minute, so a query names one object and one window                                                                                                                                                                                                                 |
| `healthEvents`    | Logging `entries:list` on `container.googleapis.com%2Fnotifications`                                                                                                          | `logging.logEntries.list`                                                                               | cluster notifications (`UpgradeAvailableEvent`, `UpgradeEvent`, `UpgradeInfoEvent`, `SecurityBulletinEvent`) go to Cloud Logging by default, so no Pub/Sub topic is needed                                                                                                                                                                                                                                                                                                                                                                                                        |
| `loadBalancers`   | Compute `networkEndpointGroups.listNetworkEndpoints` with `healthStatus: SHOW`, `backendServices.get`, `backendServices.getHealth` and their regional forms (POST, read-only) | `compute.networkEndpointGroups.get`, `compute.backendServices.get`, `compute.regionBackendServices.get` | from a Service's `cloud.google.com/neg-status`, an Ingress's `ingress.kubernetes.io/backends` (which already says HEALTHY or UNHEALTHY, read by the checks with no call), a Gateway's `networking.gke.io/backend-services` and a Service's `service.kubernetes.io/backend-service`; `healthState` `HEALTHY`, `UNHEALTHY`, `DRAINING`, `TIMEOUT`, `UNKNOWN`. A Gateway's own conditions come from the cluster first. Code in `features/load-balancers/main/gcp-lb.ts`                                                                                                              |
| `volumes`         | Compute `disks.get`, `disks.aggregatedList`                                                                                                                                   | `compute.disks.get`, `compute.disks.list`                                                               | `users[]` empty means not attached; the PD CSI driver writes the PV and PVC names as JSON into `description`, not labels                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ipCapacity`      | `clusters.get`                                                                                                                                                                | `container.clusters.get`                                                                                | `ipAllocationPolicy.defaultPodIpv4RangeUtilization` (reserved per-node blocks, not live pods) and `additionalPodRangesConfig`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `identity`        | IAM `serviceAccounts.getIamPolicy`                                                                                                                                            | `iam.serviceAccounts.getIamPolicy`                                                                      | the legacy link needs both the `iam.gke.io/gcp-service-account` annotation and a `roles/iam.workloadIdentityUser` binding for `serviceAccount:<project>.svc.id.goog[<ns>/<ksa>]`; grants to `principal://…/subject/ns/<ns>/sa/<ksa>` sit on the target resources and cannot be listed from the ServiceAccount                                                                                                                                                                                                                                                                     |
| `discovery`       | `projects.locations.clusters.list` with location `-`                                                                                                                          | `container.clusters.list`                                                                               | per project the user names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

**Docs:**

- [Use control plane metrics](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/control-plane-metrics)
- [Configure metrics collection](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/configure-metrics)
- [Autopilot and Standard feature comparison](https://docs.cloud.google.com/kubernetes-engine/docs/resources/autopilot-standard-feature-comparison)
- [Query using the Prometheus API](https://docs.cloud.google.com/stackdriver/docs/managed-prometheus/query-api-ui)
- [PromQL `query_range` reference](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v1/projects.location.prometheus.api.v1/query_range)
- [Monitored resource `prometheus_target`](https://docs.cloud.google.com/monitoring/api/resources)
- [Cloud Monitoring access control](https://docs.cloud.google.com/monitoring/access-control)
- [Cloud Monitoring quotas](https://docs.cloud.google.com/monitoring/quotas)
- [Google Cloud Observability pricing](https://cloud.google.com/stackdriver/pricing)
- [`projects.locations.clusters`](https://docs.cloud.google.com/kubernetes-engine/docs/reference/rest/v1/projects.locations.clusters)
- [Authentication to the API server (`gke-gcloud-auth-plugin`)](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/api-server-authentication)
- [GKE versioning](https://docs.cloud.google.com/kubernetes-engine/versioning)
- [Application Default Credentials](https://docs.cloud.google.com/docs/authentication/application-default-credentials)
- [Control plane logs](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/about-logs)
- [Deprecation insights](https://docs.cloud.google.com/kubernetes-engine/docs/deprecations/viewing-deprecation-insights-and-recommendations)
- [Recommender quotas](https://docs.cloud.google.com/recommender/quotas)
- [Audit logging in GKE](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/audit-logging)
- [Logging `entries:list`](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/entries/list)
- [Cloud Logging quotas](https://docs.cloud.google.com/logging/quotas)
- [Cluster notifications](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/cluster-notifications)
- [Workload Identity Federation for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/workload-identity)
- [`backendServices.getHealth`](https://docs.cloud.google.com/compute/docs/reference/rest/v1/backendServices/getHealth)
- [GKE IP utilization insights](https://docs.cloud.google.com/network-intelligence-center/docs/network-analyzer/insights/kubernetes-engine/gke-ip-utilization)

## Azure AKS (stub)

The provider detects AKS and reads the generic Kubernetes API sources, so that
the badge and the Distro column name it. Nothing of Azure is read. This
section records what the rest of a provider needs, for whoever writes it.

**Detection:** API host `*.hcp.<region>.azmk8s.io` (private clusters
`*.privatelink.<region>.azmk8s.io`); `kubelogin` as the credential plugin with
the AKS server application id `6dae42f8-4368-4678-94ff-3960e28e3630`; node
labels `kubernetes.azure.com/agentpool` and `kubernetes.azure.com/cluster`.

**Sources:**

- `azure-metrics`: platform metrics of `Microsoft.ContainerService/managedClusters`
  through `GET https://management.azure.com/<resource id>/providers/Microsoft.Insights/metrics`
  (`metricnames`, `timespan`, `interval`, `aggregation`, `$filter`,
  `api-version`), role **Monitoring Reader**. Generally available:
  `apiserver_cpu_usage_percentage`, `apiserver_memory_usage_percentage`,
  `etcd_cpu_usage_percentage`, `etcd_memory_usage_percentage`,
  `etcd_database_usage_percentage`, which map to `resources.*` and
  `storage.dbUsagePercent`. In preview: `apiserver_current_inflight_requests`,
  `apiserver_flowcontrol_executing_seats`, `scheduler_schedule_attempts_rate`.
- `prometheus-http`: control-plane metrics through Azure Monitor managed
  Prometheus (`az aks update --enable-control-plane-metrics`), with the API
  server and etcd on by default and the scheduler and controller manager
  opt-in in `ama-metrics-settings-configmap`; read from the Azure Monitor
  workspace's query endpoint with Monitoring Reader on the workspace.
- the generic Kubernetes API sources.

**Credentials:** `az account get-access-token` for `kubelogin`'s `azurecli`
mode; `DefaultAzureCredential` of `@azure/identity` otherwise. Identity check
by the cluster's `fqdn` against the kubeconfig's server.

**Docs:**

- [Supported metrics for managedClusters](https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-containerservice-managedclusters-metrics)
- [Monitor the control plane with managed Prometheus](https://learn.microsoft.com/en-us/azure/aks/control-plane-metrics-monitor)
- [Azure Monitor metrics REST API](https://learn.microsoft.com/en-us/azure/azure-monitor/metrics/rest-api-walkthrough)
- [kubelogin authentication](https://learn.microsoft.com/en-us/azure/aks/kubelogin-authentication)
- [Credential chains in the Azure SDK for JavaScript](https://learn.microsoft.com/en-us/azure/developer/javascript/sdk/authentication/credential-chains)

## Keeping a provider current

The platforms change their metric lists, version floors and prices without
telling anyone. To check a provider:

1. Re-read the pages of its **Docs** list, the control-plane metrics page
   first. For EKS: the CloudWatch page's metric table and the raw-metrics
   page's paths and RBAC. For GKE: the metric tables of "Use control plane
   metrics" with their version floors, and the pricing page. For generic: the
   metrics reference, for renamed, deprecated and hidden metrics.
2. Compare them with the provider's mappings, `notExposed` and permissions.
3. Record a fresh response of every path the provider reads from a real
   cluster of the platform, and look for the families of its mappings that
   are missing, renamed or deprecated.
4. Change code, fixtures and this guide together, and update the provider's
   note in the appendix.

Kubernetes deprecates a metric before hiding it, and says so in the metric's
HELP text (`(Deprecated since X)`). The engine logs, once per cluster, each
mapped family whose HELP says so (`[CONTROL-PLANE]` in the main process's
log), which is the earliest warning that a mapping needs a successor.

## Appendix: verification notes

Each note says what was not settled when the facts of a section were checked
against the platform's documentation. Update a provider's note whenever you
change it, and when you settle a question, move the answer into its section.

**Generic Kubernetes:** checked against the Kubernetes documentation for
v1.37. Open: whether the API server's proxy to a scheduler or
controller manager pod (`pods/https:kube-scheduler-<node>:10259/proxy/metrics`)
carries the user's authorization (believed not); to be tested on a kubeadm
cluster with a non-loopback bind address.

**Amazon EKS:** open:

- the CloudWatch page lists `etcd_mvcc_db_total_size_in_bytes` and the
  admission latency metrics, while CloudWatch's list of metrics by resource
  lists `apiserver_storage_size_bytes` and omits them; settle with
  `ListMetrics` on a real cluster;
- whether a `Sum` of the counter metrics per minute is the count in that
  minute;
- whether the API server's raw `/metrics` on EKS includes
  `apiserver_storage_size_bytes`;
- the node label of Fargate nodes and the `-eks-` suffix of the server
  version, neither documented;
- the developer guide and the package README of the SDK give different orders
  for the default credential chain; the provider does not depend on the order,
  as it names the profile;
- whether the error of a failed `credential_process` carries the command's
  stderr in the SDK version the app ships; the fake-process test settles it;
- the stack tag of a Service's load balancer (believed `namespace/name`), and
  the PV tags of the EBS CSI driver, which depend on its flags;
- whether AWS Health's version catalog (`DescribeServiceLifecycle`) needs a
  premium support plan like the rest of the Health API.

**Google GKE:** open:

- the read quota of the Monitoring API in requests per minute, which the
  documentation leaves to the Quotas page of the console;
- whether the PromQL API checks `monitoring.timeSeries.list` exactly;
- any GKE restriction on the API server's raw `/metrics`;
- whether a user's ADC needs a quota project for the Monitoring API;
- the price of the Extended channel and the cost of reading audit logs come
  from the pricing pages' summaries, which did not render in full;
- the refresh cadence of deprecation insights.

**Azure AKS:** open: the format of
`providerID` and the query endpoint and token audience of an Azure Monitor
workspace.
