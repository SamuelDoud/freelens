# Control plane

**Control plane**, right below **Cluster** in the sidebar, shows the health of
the cluster's control plane: the API server, flow control, storage, the
scheduler, the controller manager, the admission webhooks and the readiness
checks. It works on any cluster from the Kubernetes API alone, with your own
credentials and permissions, and needs nothing installed in the cluster.

The sidebar item carries a dot for the control plane's health; the page's header
names the detected platform (`K8s`, `EKS`, `GKE`, `AKS`). It opens, like
**Workloads**, to its pages: **Overview**, **API server**, **Flow control**,
**Storage**, **Scheduler**, **Controller manager** and **Webhooks**. A part
the platform publishes nothing of is not listed: the controller manager on a
kubeadm cluster or on AKS. The information strip at the top of the cluster
overview starts with the same health, with the API server's p99 latency and
error share once the page has been open in the session; the health opens the
overview, the numbers the API server's page.

## The pages

Every page has the same header:

- the platform, what detection saw (the credential plugin, the API host, the
  kubeconfig's names, the version), the region and cluster name when the
  kubeconfig names them, and one chip per source. A chip opens the source's
  state: available, or why not and what fixes it;
- the time range, which every page shares, and **Ask AI**, which on a part's
  page asks about that part.

**Overview:**

- **Cloud credentials:** on EKS, GKE and AKS, which credentials the history
  and the posture read with, or why none are tied, with a link to Cluster
  Settings → Cloud, where they are picked (see
  [Cloud integration](cloud-integration.md#credentials)).
- **Health:** one tile per golden signal: readiness, server errors, p99
  latency, flow-control rejections, database size, unscheduled pods and the
  slowest webhook. A tile is yellow or red past the catalog's thresholds, and
  opens the page of its chart.
- **One line per part:** its health dot, its main values and how many of its
  metrics have no data; the name opens its page.
- **Health checks:** the readiness and liveness checks and the leader leases.

**A part's page** has a chart per metric split by its dimension: by verb, by
status, by priority level, by webhook. A dimension with many values shows its
top values and "other". The webhooks page lists the webhook configurations
with their failure policy and timeout.

**What the platform never publishes** is left out of every page, tile and
line: etcd's own metrics and the database's quota on EKS, GKE and AKS; on a
kubeadm cluster the scheduler's and controller manager's own metrics, which
they serve on their own hosts, bound to `127.0.0.1`, out of the API server's
reach, so unscheduled pods and the leader leases stand in for them.

**What has no data now** says why, in one line per reason on its page, with
what fixes it. On the overview, a reason that several parts share is said
once, at the top.

- **Not exposed:** the cluster's API server does not serve it, or only the
  history has it (choose a range) or only Live does.
- **Not allowed:** the API server refused a read. The line has the
  ClusterRole to copy, with a binding to fill in.
- **No cloud credentials**, **Credentials expired**, **Refused by the cloud:**
  for the history on a range, with a link to Cluster Settings → Cloud or the
  command that signs in again.
- **Unreachable:** the request failed or timed out; it is tried again after
  a minute.
- **Sampling:** a rate needs a second sample, 15 seconds after the first.

**Ranges:** **Live** shows what was sampled since the page opened, at most the
last 15 minutes. The longer ranges come from a history source: CloudWatch on
EKS, Cloud Monitoring on GKE, read with the cloud credentials tied to the
cluster (see [Cloud integration](cloud-integration.md#credentials)). A metric
only the history has says so in Live, and one only Live has says so in a
range. On a cluster without a history source the ranges say what would give
one.

**Ask AI** opens a chat that starts from the `control_plane_health` tool.

Rates computed from the API server's `/metrics` are one API server's view: a
control plane with several API servers answers each request from one of them.
The charts say "one API server of N" when there are several.

## What it costs

| When                                      | What                                                                                                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The cluster connects                      | Detection from the kubeconfig, the version and discovery Freelens already has: no request                                                                                                                                                                     |
| A cluster's window is open                | One `GET /readyz` every five minutes, its status code only, for the sidebar's dot and the overview's line                                                                                                                                                     |
| A page is open and shown                  | Every 15 seconds: `/metrics`, `/readyz?verbose` and `/livez?verbose`, two Leases, one list of unscheduled pods (metadata only, at most 500); every five minutes the webhook configurations and the API servers' leases; once, one node                        |
| The AI tool asks while the page is closed | Two samples ten seconds apart                                                                                                                                                                                                                                 |
| A range is chosen (EKS, GKE)              | The cloud's history for the range: one CloudWatch `GetMetricData`, or one grouped Cloud Monitoring query per metric; again every five minutes (CloudWatch) or two (Cloud Monitoring) while the page stays on the range. Billed, and counted by the cost guard |

Every page reads the same samples, so changing page neither starts nor stops
a request, and the series stay whole. Nothing is watched. `/metrics` is parsed in a worker thread of the main
process, which keeps only the metric families the page shows, so a large
cluster's `/metrics` never blocks the window. When a sample takes more than
five seconds, the interval stretches to three times its duration. Sampling
pauses as soon as the window is hidden or another cluster is shown, and stops
a minute after you leave the pages. The samples are dropped ten minutes later,
and when the cluster disconnects.

## Permissions

The page reads with your credentials. The built-in ClusterRole
`system:monitoring` allows `/metrics`, `/readyz` and `/livez`; the Leases,
unscheduled pods, webhook configurations and the node need `get` or `list` on
them. A ClusterRole with exactly these rules, `freelens-control-plane-viewer`,
is in [cloud-providers.md](./cloud-providers.md#generic-kubernetes), and the
page offers it where a read was refused.

## For AI agents

`control_plane_health(window, component)` gives an agent what the pages
show, as text: the platform by name and region, each source's state, one line
naming what the platform does not publish, per metric its current value,
minimum, average, p95, maximum and trend over the window, the change that
crossed a threshold ("above 1% since 14:02 UTC"), the top webhooks, resources
and priority levels by name, and why the other metrics have no data. It is about 8 KB at most, never names an account id, ARN or
profile, and is marked as cluster data, since those names come from whoever
runs the cluster. It reads the page's samples, or takes two samples ten
seconds apart when the page is closed. `open_view` opens the overview as
`control-plane`, and each part's page as `control-plane-api-server`,
`control-plane-flow-control`, `control-plane-storage`,
`control-plane-scheduler`, `control-plane-controller-manager` and
`control-plane-webhooks`.

## Platforms

Detection recognises EKS, GKE and AKS from the kubeconfig's credential plugin,
the API host, the names `aws eks update-kubeconfig` and `gcloud container
clusters get-credentials` write, discovery and the version. A cluster none of
them claims is generic Kubernetes. The same detection fills the Catalog's
**Distro** column. On EKS, GKE and AKS the page reads the same Kubernetes API
sources as on any cluster, and the badge says "preview":

- **EKS** adds the scheduler's and controller manager's metrics, which EKS
  serves through the Kubernetes API (`metrics.eks.amazonaws.com`, 1.28 and
  later) with no cloud credentials, and CloudWatch's history.
- **GKE** adds Cloud Monitoring's history, the scheduler's included, when the
  cluster's owner turned the control-plane metrics on; when not, the page
  shows the command that turns them on and what it costs.
- **AKS** reads only the Kubernetes API.

The provider can be chosen in Cluster Settings → Cloud. Each platform's
sources are described in [cloud-providers.md](./cloud-providers.md).
