# Upgrade preflight

The **Upgrade preflight** tab of the Checks page shows what a Kubernetes
upgrade would break, before you start it. Pick the version you plan to upgrade
to, which defaults to the next minor after the cluster's, and run it. The
preflight only reads, runs when you ask, and the **Cancel** button stops it.
Each finding opens its object and has the robot button that asks the AI chat to
explain it, as on the rest of the Checks page.

Unlike the other checks, the preflight does not run in the background: it
reads Secrets, which can be many and large, and lists that the other checks
leave alone.

## What it looks for

- **Objects applied with an API version the target removes.** `kubectl apply`
  keeps the manifest it applied in the `kubectl.kubernetes.io/last-applied-configuration`
  annotation. When its `apiVersion` is one the target no longer serves, the same
  manifest fails after the upgrade. Only the `apiVersion` is read from the
  annotation, and nothing of it is kept.
- **Helm releases with such an API version.** The manifest of the deployed
  revision of each release is decoded one release at a time, reduced to the
  objects that use a removed API version, and dropped. Releases are found by the
  labels Helm puts on its Secrets and ConfigMaps, so nothing is decoded to find
  the deployed revision. A release that unpacks to more than 32 MiB is not read,
  and the preflight says how many were skipped for that.
- **Clients still calling a removed API.** When the account may read the API
  server's `/metrics`, the `apiserver_requested_deprecated_apis` series name the
  APIs that some client, a controller or a script, called, with the release that
  removes each. The preflight says when it cannot read them.
- **PodSecurityPolicies, removed volume plugins and dockershim**, where the
  objects show them: PodSecurityPolicy objects, in-tree volume plugins in
  PersistentVolumes and pod templates that the target's kubelet no longer has,
  and nodes whose container runtime is Docker Engine.
- **Version skew.** A kubelet or kube-proxy may be at most three minor versions
  behind the API server, and never ahead of it. Nodes that would be outside that
  after the upgrade are grouped by version, one finding each.
- **What blocks an upgrade.** APIServices that are not available, webhooks whose
  Service is missing or has no ready pod, and PodDisruptionBudgets that allow no
  disruption, which block draining nodes.
- **Add-ons.** CoreDNS, kube-proxy, the common network plugins, ingress-nginx,
  cert-manager, metrics-server and CSI drivers are recognised by their images.
  Each is listed with its version and a link to where its maintainers state the
  Kubernetes versions it supports. Freelens keeps no compatibility table of its
  own, because it would go stale: the link is the source.

## Where the removed APIs come from

The table of API versions removed by each Kubernetes release is
`packages/core/src/features/cluster-checks/common/preflight/removed-apis.ts`.
It follows the [Kubernetes deprecation guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/),
and a release that removes more is one more row there.

## What it cannot see

A clean result means that nothing was found in what could be read, and the notes
under the target say what could not be read. An API version that appears only in
a manifest outside the cluster, in a Git repository, is not seen: the annotation
and the Helm record are what the cluster remembers.

## Always-on hygiene checks

Two checks of the Findings tab come with this: **Privileged containers** and
**Host network, PID or paths**, for workloads outside `kube-system`. Charts
often default to these. The existing checks already cover containers without
requests or a memory limit.

A kind of which the cluster has more than 5,000 objects (APIServices, PodSecurityPolicies,
PersistentVolumes) is read up to that many, and the preflight says that the rest were not checked.
