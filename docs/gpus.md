# GPUs

On a cluster that has nodes with GPUs, **GPUs** appears in the sidebar right
below **Nodes**. It shows each GPU's use, memory, temperature, power, clocks
and errors, which pods hold GPUs and leave them idle, and which pods wait for
GPUs. Checks find the GPU problems that need someone, and the AI chat reads
the GPUs with its `gpu_health` tool.

Nothing of it shows on a cluster without GPUs, and nothing shows on objects
that have nothing to do with GPUs: the Nodes and Pods lists get no column, a
node's details get a GPU section only when the node has GPUs, and a pod's only
when the pod asks for them.

## Which GPUs

A node has GPUs when its capacity has one of these resources, which the
vendors' device plugins advertise:

| Resource                                                          | GPUs                                    |
| ----------------------------------------------------------------- | --------------------------------------- |
| `nvidia.com/gpu`, `nvidia.com/gpu.shared`                         | NVIDIA, whole or shared by time-slicing |
| `nvidia.com/mig-<profile>`                                        | NVIDIA MIG instances                    |
| `amd.com/gpu`                                                     | AMD                                     |
| `aws.amazon.com/neuron`, `neurondevice`, `neuroncore`             | AWS Inferentia and Trainium             |
| `gpu.intel.com/i915`, `gpu.intel.com/xe`, other `gpu.intel.com/*` | Intel                                   |
| `habana.ai/gaudi`                                                 | Intel Gaudi                             |

Freelens finds them in the nodes the window already holds, and sends no
request of its own to do so. A node whose allocatable count is lower than its
capacity has devices the device plugin found unhealthy.

GPUs that a cluster offers only through Dynamic Resource Allocation (DRA),
with no extended resource on the node, are not shown.

The metrics of NVIDIA GPUs are read. For AMD, Neuron, Intel and Gaudi GPUs,
the page shows the allocation, the pods that hold or wait for them, and the
checks that need no metrics.

## The page

- **Sources:** one chip per source, **Prometheus** and **Exporters**. A chip
  opens the source's state, or why it is not used and what fixes it.
- **Range:** **Live**, or 1h, 6h, 24h and 7d from the cluster's Prometheus.
  **Live from exporters** reads the exporters of the nodes in view even when
  Prometheus has the metrics, for values fresher than its scrape.
- **Ask AI** opens a chat that starts from `gpu_health`.
- **Tiles:** the GPUs and their models, how many pods asked for, how busy
  they are (average and p95), their memory, the pods holding idle GPUs, the
  problems the checks found, and the pods waiting for GPUs.
- **Nodes:** the GPU nodes, ten to a page, the ones with problems first. A row
  opens to its GPUs and MIG instances: how busy, memory used of total,
  temperature, power against its limit, SM and memory clocks, throttling,
  the last XID error, memory errors, and the pods that use it.
- **Pods using GPUs:** every pod that holds GPUs, the idle ones first, with
  how busy its GPUs are and the memory it holds.
- **Waiting for GPUs:** the pods that ask for GPUs and are not on a node,
  with the scheduler's message.

"Busy" is the larger of the GPU's utilisation and its engine activity, as a
MIG instance reports only the second.

A line at the top says what keeps the data incomplete, once, with what fixes
it:

- **No exporter:** no metrics exporter runs on the GPU nodes. NVIDIA's GPU
  Operator runs the DCGM exporter on every GPU node; so does the
  `dcgm-exporter` Helm chart.
- **Not collected:** the exporter does not publish ECC errors, throttling or
  the power limit. The GPU Operator's default set of metrics leaves them out.
  The line gives the lines to add to the exporter's collectors CSV. A metric
  that is not collected is shown as unknown, never as healthy.
- **No XID reported:** the DCGM exporter publishes XID errors only once one
  has happened since it started, so their absence cannot tell a healthy GPU
  from an exporter that does not collect them.
- **No pod mapping:** the exporter does not label GPUs with the pods that use
  them, so a pod's use is known only where one pod holds every GPU of its
  node. The DCGM exporter labels them when run with
  `DCGM_EXPORTER_KUBERNETES=true` and the kubelet's pod-resources socket
  mounted, as the GPU Operator runs it.
- **Needs Prometheus:** idle GPUs, throttling and the ranges need the
  cluster's Prometheus to scrape the exporter.

## Sources

**The cluster's Prometheus** is the one Cluster Settings → Metrics names, or
the one auto-detection finds, as for the other charts of Freelens. One query
learns which of the exporter's metrics it holds, under which names, and which
label names the node; it is asked again every 30 minutes, or every minute
while there is none. On GKE with Managed Prometheus as the metrics source, the
managed DCGM metrics are read the same way, filtered by the cluster's name.

**The exporters** are read through the API server's pod proxy
(`/api/v1/namespaces/<namespace>/pods/<pod>:<port>/proxy/metrics`), and their
text is parsed in a worker thread of the main process, keeping only the
metrics the page shows. They give Live values only. Exporter pods are found
among the pods the window holds, by the labels the GPU Operator and the
`dcgm-exporter` chart give them (`app=nvidia-dcgm-exporter`,
`app.kubernetes.io/name=dcgm-exporter`), and their port by its name
(`metrics`), else 9400.

Live comes from Prometheus when it has the metrics, else from the exporters.

The DCGM exporter renamed its metrics with their units in version 4.9
(`DCGM_FI_DEV_GPU_UTIL`, in percent, became `DCGM_FI_DEV_GPU_UTIL_RATIO`);
both names are read. So are the `_total` suffix that an OpenTelemetry
pipeline adds to counters, and the `exported_pod` and `exported_namespace`
labels that a scrape without `honor_labels` writes.

A pod a series names is believed only when the cluster confirms it: a pod
that asks for GPUs on that node. A pipeline between the exporter and
Prometheus can stamp its own pod on a series, and an OpenTelemetry collector
does so on the series of an idle GPU.

## What it costs

| When                                   | What                                                                                                                                                                                                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A cluster without GPUs                 | A pass over the capacity of the nodes the window holds, at most every five seconds. No request.                                                                                                                                                                                  |
| A cluster with GPUs, nothing open      | The same, and the GPU checks while the checks run (below).                                                                                                                                                                                                                       |
| The page or a GPU section is shown     | From Prometheus, two queries every 30 seconds: the fleet's tiles, and every metric of the nodes in view. Or, from the exporters, the exporters of the nodes in view every 15 seconds, at most 15 a round and 4 at a time, and 5 more nodes each round to fill the fleet's tiles. |
| A range is chosen                      | One range query, again every five minutes while the range stays.                                                                                                                                                                                                                 |
| The checks run (in the background too) | With Prometheus, one query per check that needs metrics, at most every five minutes, answering only the GPUs that have a problem, at most 200 each. Without Prometheus, nothing: they use what a GPU view read in the last ten minutes.                                          |
| The AI chat asks                       | What a GPU view read in the last interval, or one read of at most ten nodes.                                                                                                                                                                                                     |

Nothing runs on a timer in the main process: each request of a visible view
reads what is due and answers from what was read, so reading stops with the
view. A source that answers slowly is asked at three times its last duration.
A cluster's readings are kept ten minutes after the last request, and dropped
when it disconnects. Live series are kept for the GPUs in view, 200 at most,
over the last 15 minutes.

## Permissions

The page reads with your credentials.

- **The GPUs and the pods:** `list` and `watch` on nodes and pods, which the
  other views need too.
- **Prometheus:** `get` and `create` on `services/proxy` in the Prometheus
  Service's namespace, as for Freelens's other metrics; nothing with a direct
  URL. A refused query shows the Role to copy.
- **The exporters:** `get` on `pods/proxy` in the exporter's namespace. It
  reaches any port of any pod of that namespace, so bind it there and nowhere
  else; it cannot be narrowed to the exporter's pods, whose names change at
  every rollout. A refused read shows the Role to copy:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: freelens-gpu-metrics-reader
  namespace: gpu-operator
rules:
  - apiGroups: [""]
    resources: ["pods/proxy"]
    verbs: ["get"]
```

A private control plane, such as a private GKE or EKS cluster, may not reach
pods on the exporter's port. The exporters' chip then says the proxy could not
reach them; read the GPUs through Prometheus instead.

## Checks

The **GPUs** checks are on the Checks page with the others. They find nothing,
and read no pod, on a cluster without GPU nodes.

| Check                  | Severity             | Finds                                                                                                                                 |
| ---------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Pod waiting for GPUs   | warning              | A pod the scheduler could not place for two minutes, that asks for GPUs, with the scheduler's message                                 |
| GPU not healthy        | warning              | A node whose device plugin reports fewer GPUs allocatable than it has                                                                 |
| GPU node not monitored | warning              | A GPU node without the exporter that runs on the other GPU nodes of its vendor, once it has been ready ten minutes                    |
| GPU idle               | warning              | A pod that holds GPUs which stayed under the threshold for the whole window, and has run that long: its GPUs, and the memory it holds |
| GPU XID error          | by the XID           | An XID error in the last hour, on the GPU's node, with the pods using the GPU                                                         |
| GPU memory errors      | critical, or warning | Uncorrectable ECC errors in the last day, a failed row remap, or a retirement waiting for a GPU reset                                 |
| GPU throttled          | warning              | A GPU slowed down for heat, a hardware slowdown or a power brake for a fifth of the last 15 minutes; the usual power cap is not one   |

The first three read only the cluster's objects. The others read the GPU
metrics, and need the cluster's Prometheus for the idle GPUs and the
throttling, which need a window of values.

- **GPU idle** counts a GPU as idle under 5 % for 60 minutes by default. Both
  are set at the top of the Checks page, on a cluster with GPUs. An inference
  server waiting for requests holds its GPU too: clear its finding if that is
  intended.
- **GPU XID error** grades each XID by what NVIDIA's catalog says of it:
  critical for faults of the GPU or the driver (48, 63, 64, 74, 79, 92, 94,
  95, 119, 120, 140), info for those that usually come from the application
  (13, 31, 43, 45), warning for the others.

## For AI agents

`gpu_health({ node?, namespace?, pod? })` gives an agent what the page shows,
as text of at most 8 KB, marked as cluster data. Without arguments it is about
the whole cluster; `node` narrows it to a node, `namespace` to a namespace's
pods, and `namespace` with `pod` to one pod. It has:

- the GPUs by model, how many pods asked for, and the unhealthy devices;
- each source's state, and why a source is not used;
- the fleet's use, memory, temperature and power;
- what the exporter does not collect, said as unknown;
- the findings of the GPU checks by check, five of each with the count;
- the GPUs in scope, the worst first, with their values and pods;
- the pods waiting for GPUs, the GPU nodes without an exporter, and whether
  the exporter labels GPUs with pods.

It reads what a GPU view read in the last interval, or reads the nodes in
scope once, and starts no polling. A chat is offered the tool only when one of
its clusters has GPU nodes. `open_view` opens the page as `gpus`.

## Not yet

- **EKS:** Container Insights publishes GPU metrics to CloudWatch, which the
  cloud integration could read. It is billed per metric read, and is not read.
- **Other exporters:** AMD's device metrics exporter, AWS's neuron-monitor and
  Intel's exporters are not mapped. A mapping is a definition in
  `packages/core/src/features/gpus/common/exporters.ts`: the exporter's pod
  labels and port, and for each metric of the catalog the families that give
  it with their unit's scale, or why it has none. The contract test fails
  until every metric of the catalog is one or the other.
