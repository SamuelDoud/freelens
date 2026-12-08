# Control plane

**Control plane**, right below **Cluster** in the sidebar, shows the health of
the cluster's control plane: the API server, flow control, storage, the
scheduler, the controller manager, the admission webhooks and the readiness
checks. It works on any cluster from the Kubernetes API alone, with your own
credentials and permissions, and needs nothing installed in the cluster.

The sidebar item carries the badge of the detected platform (`K8s`, `EKS`,
`GKE`, `AKS`) and a dot for the control plane's health. The information
strip at the top of the cluster overview starts with the same health, with the
API server's p99 latency and error share once the page has been open in the
session; it links to the page.

## The page

- **Header:** the platform, what detection saw (the credential plugin, the
  API host, the kubeconfig's names, the version), the region and cluster name
  when the kubeconfig names them, and one chip per source. A chip opens the
  source's state: available, or why not and what fixes it.
- **Health:** one tile per golden signal: readiness, server errors, p99
  latency, flow-control rejections, database size, unscheduled pods and the
  slowest webhook. A tile is yellow or red past the catalog's thresholds, and
  opens its chart.
- **Sections:** API server, flow control, storage, scheduler, controller
  manager, webhooks and health checks, with a chart per metric split by its
  dimension: by verb, by status, by priority level, by webhook. A dimension
  with many values shows its top values and "other". The webhooks section
  lists the webhook configurations with their failure policy and timeout.
- **What has no data** says why, in one line per reason in its section, with
  what fixes it:
  - **Not exposed:** the platform does not publish it, with the reason and
    the platform's documentation. On a kubeadm cluster the scheduler, the
    controller manager and etcd serve their metrics on their own hosts, bound
    to `127.0.0.1`, which the API server cannot reach; unscheduled pods and
    the leader leases stand in for them.
  - **Not allowed:** the API server refused a read. The line has the
    ClusterRole to copy, with a binding to fill in.
  - **Unreachable:** the request failed or timed out; it is tried again after
    a minute.
  - **Sampling:** a rate needs a second sample, 15 seconds after the first.
- **Ranges:** **Live** shows what was sampled since the page opened, at most
  the last 15 minutes. The longer ranges come from a history source:
  CloudWatch on EKS, Cloud Monitoring on GKE, read with the cloud credentials
  the kubeconfig uses (see [Cloud integration](cloud-integration.md)). A
  metric only the history has says so in Live, and one only Live has says so
  in a range. On a cluster without a history source the ranges say what would
  give one.
- **Ask AI** opens a chat that starts from the `control_plane_health` tool.

Rates computed from the API server's `/metrics` are one API server's view: a
control plane with several API servers answers each request from one of them.
The charts say "one API server of N" when there are several.

## What it costs

| When                                      | What                                                                                                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The cluster connects                      | Detection from the kubeconfig, the version and discovery Freelens already has: no request                                                                                                                                                                     |
| A cluster's window is open                | One `GET /readyz` every five minutes, its status code only, for the sidebar's dot and the overview's line                                                                                                                                                     |
| The page is open and shown                | Every 15 seconds: `/metrics`, `/readyz?verbose` and `/livez?verbose`, two Leases, one list of unscheduled pods (metadata only, at most 500); every five minutes the webhook configurations and the API servers' leases; once, one node                        |
| The AI tool asks while the page is closed | Two samples ten seconds apart                                                                                                                                                                                                                                 |
| A range is chosen (EKS, GKE)              | The cloud's history for the range: one CloudWatch `GetMetricData`, or one grouped Cloud Monitoring query per metric; again every five minutes (CloudWatch) or two (Cloud Monitoring) while the page stays on the range. Billed, and counted by the cost guard |

Nothing is watched. `/metrics` is parsed in a worker thread of the main
process, which keeps only the metric families the page shows, so a large
cluster's `/metrics` never blocks the window. When a sample takes more than
five seconds, the interval stretches to three times its duration. Sampling
pauses as soon as the window is hidden or another cluster is shown, and stops
a minute after you leave the page. The samples are dropped ten minutes later,
and when the cluster disconnects.

## Permissions

The page reads with your credentials. The built-in ClusterRole
`system:monitoring` allows `/metrics`, `/readyz` and `/livez`; the Leases,
unscheduled pods, webhook configurations and the node need `get` or `list` on
them. A ClusterRole with exactly these rules, `freelens-control-plane-viewer`,
is in [cloud-providers.md](./cloud-providers.md#generic-kubernetes), and the
page offers it where a read was refused.

## For AI agents

`control_plane_health(window, component)` gives an agent what the page shows,
as text: the platform by name and region, each source's state, per metric its
current value, minimum, average, p95, maximum and trend over the window, the
change that crossed a threshold ("above 1% since 14:02 UTC"), the top
webhooks, resources and priority levels by name, and why the other metrics
have no data. It is about 8 KB at most, never names an account id, ARN or
profile, and is marked as cluster data, since those names come from whoever
runs the cluster. It reads the page's samples, or takes two samples ten
seconds apart when the page is closed. `open_view` opens the page.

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
