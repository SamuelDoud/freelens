# Cloud integration

Freelens reads the cloud a cluster runs in, EKS on AWS and GKE on Google
Cloud, for what the Kubernetes API cannot tell: the control plane's history,
the cluster's cloud configuration and the platform's own upgrade findings. It
is on by default, and it is safe at that because of the rules below. Every
call it may make is listed in **Preferences → Cloud**, where everything can be
turned off.

## What it reads

| Feature               | What you see                                                                                                                                                                | Default |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Control-plane history | The **1 h**, **6 h**, **24 h** and **7 d** ranges of the [Control plane](control-plane.md) page: CloudWatch on EKS, Cloud Monitoring on GKE                                 | on      |
| Posture checks        | Findings on the [Checks](checks.md) page about the cluster's cloud configuration                                                                                            | on      |
| Upgrade insights      | The platform's own findings in **Upgrade preflight**: EKS cluster insights, GKE deprecation insights, with the clients that still call old APIs                             | on      |
| Load balancer health  | The cloud load balancer behind a Service, an Ingress or a Gateway and its targets' health, in their details and on the Checks page; see [Load balancers](load-balancers.md) | on      |

Planned: history from a managed Prometheus, who changed an object from the
platform's audit log, and Azure. AKS clusters are detected; nothing of Azure
is read.

On EKS the scheduler's and the controller manager's live metrics come from
the paths EKS serves through the Kubernetes API, with no cloud call at all.

The posture checks find, on the cloud cluster, its node groups, add-ons and
subnets:

- an API endpoint open to the internet;
- control-plane logs off;
- Secrets not encrypted with a key of yours;
- a Kubernetes version whose standard support ends within 90 days, is in
  extended support (EKS bills it at a higher hourly rate) or out of support;
- automatic upgrades paused, or no release channel (GKE);
- health issues the platform reports on the cluster;
- an add-on degraded, or behind the newest version for the cluster (EKS);
- a node group degraded, behind the control plane, or on an old image;
- few free addresses in the cluster's subnets (EKS, which gives pods subnet
  addresses) or in the pod range (GKE).

They are read when the checks start for a connected cluster, in the
background or on the Checks page, and every six hours while it stays
connected.
A finding about the cloud has no object in the cluster to open; it can be
cleared and turned off like any other.

## Credentials

Freelens ties a cluster to the cloud credentials its kubeconfig signs in with.
It recognises these credential commands on its own:

- **EKS:** `aws eks get-token` and `aws-iam-authenticator token`, also run
  through `aws-vault exec <profile> --`, granted's
  `assume <profile> --exec "…"`, `env NAME=value …` or `sh -c "…"` (and
  bash, zsh, dash). The profile is the command's `--profile`, else
  `AWS_PROFILE`, else the one aws-vault or granted is given; without any,
  the environment's keys and then the default profile. The region and the
  cluster's name come from the command or from the cluster's ARN.
- **GKE:** `gke-gcloud-auth-plugin`, with its gcloud account, or Application
  Default Credentials when the plugin uses them.
- **AKS:** `kubelogin --login azurecli`.

Anything else ties nothing: a token, a certificate, a wrapper Freelens does not
read, or a shell line that does more than run the command. Cluster Settings →
Cloud and the Control plane's overview then say so, naming the command. For
such an EKS cluster, pick the AWS profile in **Cluster Settings → Cloud**: the
field lists the profiles of your AWS config and credentials files
(`~/.aws/config`, `~/.aws/credentials`, or where `AWS_CONFIG_FILE` and
`AWS_SHARED_CREDENTIALS_FILE` point), by name only, and takes any other name.
The region and the cluster's name show what detection found; name them only
when it found none. A cluster whose proxy runs on another computer gets no
credentials of this one unless you name them there.

aws-vault and granted may keep a profile's keys in a keychain the AWS SDK
cannot read. The error then names the `credential_process` that hands them
over (`aws-vault export --format=json <profile>`,
`granted credential-process --profile <profile>`), to add to the profile.

How they are used:

- **Never a guess.** Freelens uses only the credentials above, and never tries
  another profile, account or project.
- **Your corporate sign-in works as it is.** The AWS SDK resolves the profile:
  `credential_process`, SSO, a role. Of your AWS files Freelens itself reads
  only the profile names the picker lists, and of gcloud's nothing. The
  commands run with your login shell's environment, never get a terminal to
  ask anything on, and are stopped after 30 seconds.
- **Nothing is stored.** Credentials stay in the memory of Freelens's main
  process until they expire, and are let go when the cluster disconnects. They
  are never written to disk or to a log, never reach a window, and never reach
  an AI model.
- **The same cluster, proven.** Before anything else, Freelens looks the
  cluster up in the cloud and checks that its endpoint is the kubeconfig's
  server. If it is not, no cloud call is made for the cluster.
- **Read-only.** Every call goes through one list of read operations;
  anything else is refused before it is sent.
- **No sign-in window.** When a session expired, Freelens shows the command to
  run (`aws sso login --profile …`, `gcloud auth login`) and, when a
  credential command failed, the last lines of what it printed, with anything
  that looks like a key or a token removed.

## Cluster Settings → Cloud

For each cluster:

- what was detected and which credentials are tied, or why none are;
- the AWS profile, region and EKS cluster name, or the Google Cloud project,
  location and GKE cluster, for a cluster whose kubeconfig ties none;
- the identity check's result, the last error with what fixes it, and when
  Freelens tries again: after a minute, then five, then only when you press
  **Try again**;
- when the posture was last read;
- **Cloud calls for this cluster**, a switch;
- **Provider**: Auto, or one you choose. **Kubernetes: no cloud calls** makes
  none for the cluster.

## Costs

Most calls are free: looking a cluster up, its add-ons, node groups, subnets
and insights, and its load balancers. The control-plane history is billed by the cloud, to the account
whose credentials read it:

- CloudWatch `GetMetricData`: per metric requested. One refresh of the page's
  history is one call for every metric the cluster publishes; it is read when
  you choose a range and every five minutes while the page stays open on it.
  `ListMetrics`, once per session, is billed per request.
- Cloud Monitoring: per time series returned. Every query is grouped, so a
  refresh returns a few dozen series; it is read every two minutes while the
  page stays open on a range. Freelens counts every read as billed, although
  each billing account has a monthly free allowance.

Nothing billed is read in the background, and the **Live** range reads no cloud
at all.

**The limit.** A monthly limit on billed reads, for this computer, in
Preferences → Cloud:

- **Scale with my clusters** (the default): $1, plus $0.50 for each cluster
  that made a billed read this month, plus $0.005 for each of its nodes (the
  most seen this month), at most $25. It never goes down within a month.
- **Fixed**: an amount you type.
- **No billed reads**: only the free calls are made.

Each billed call is estimated before it is made and refused when it would go
past the limit, then counted at what it cost. At 80% Freelens tells you once;
at 100% billed reads stop until the next month, and the history ranges say why.
The page shows this month's limit, what was spent, every operation with its
count and cost, and a live log of every call with its cluster, purpose, cost
and result. The AI models have their own limit, in AI spending.

Turning on GKE's control-plane metrics, which the page offers as a command
when they are off, bills their samples to the cluster's project. Freelens
never turns anything on.

## Turning it off

- **Use cloud APIs** in Preferences → Cloud: no cloud call at all.
- **AWS**, **Google Cloud**: per cloud.
- Each feature has its own switch.
- **Cloud calls for this cluster** in Cluster Settings → Cloud.

## Permissions

All read-only:

- **EKS:** `eks:DescribeCluster`, `eks:DescribeClusterVersions`,
  `eks:ListAddons`, `eks:DescribeAddon`, `eks:DescribeAddonVersions`,
  `eks:ListNodegroups`, `eks:DescribeNodegroup`, `ec2:DescribeSubnets`,
  `eks:ListInsights`, `eks:DescribeInsight`, `cloudwatch:ListMetrics`,
  `cloudwatch:GetMetricData`, `elasticloadbalancing:DescribeLoadBalancers`,
  `elasticloadbalancing:DescribeTargetGroups`,
  `elasticloadbalancing:DescribeTargetHealth`,
  `elasticloadbalancing:DescribeListeners`,
  `elasticloadbalancing:DescribeTags`,
  `elasticloadbalancing:DescribeInstanceHealth`; `sts:AssumeRole` only when the
  kubeconfig's plugin assumes a role. In the cluster, `get` on `ksh/metrics` and
  `kcm/metrics` of `metrics.eks.amazonaws.com`.
- **GKE:** `roles/container.clusterViewer` (`container.clusters.get`,
  `container.clusters.list`), `roles/monitoring.viewer`,
  `roles/recommender.containerDiagnosisViewer` for the insights, and
  `compute.networkEndpointGroups.get`, `compute.backendServices.get` and
  `compute.regionBackendServices.get` (in `roles/compute.viewer`) for the load
  balancers.

A permission missing gives a message naming it; the rest still works.

## Validating on a real cluster

For a first run on an EKS or GKE cluster. Everything here only reads; nothing is
changed in the cloud or the cluster.

**Before:** sign in as you usually do (`aws sso login`, your
`credential_process`, `gcloud auth login`), and open the cluster once with
`kubectl` to be sure the kubeconfig works.

**EKS:**

1. Open the cluster. **Cluster Settings → Cloud** says EKS, the profile and
   region, and "Credentials are tied".
2. Open **Control plane**. The badge says EKS. The scheduler and controller
   manager pages fill within 30 seconds (from the EKS paths, no cloud call).
   Cluster Settings → Cloud now says the identity was verified, with the
   endpoint.
3. Choose **1 h**, then **24 h**. The charts fill from CloudWatch. Compare a
   few with the EKS console's Observability tab for the same window: requests,
   4xx and 5xx, p99 latency by verb, pending pods, storage size.
4. **Preferences → Cloud:** the call log shows `eks:DescribeCluster`,
   `cloudwatch:ListMetrics` and `cloudwatch:GetMetricData`, with costs of
   fractions of a cent.
5. **Checks:** after a minute, the posture findings (endpoint, logging,
   version, add-ons, node groups, subnets) appear under their groups. Compare
   with the console.
6. **Upgrade preflight** for the next version: the EKS insights appear, with
   the clients of deprecated APIs.
7. Open the details of a Service of type LoadBalancer, and of an Ingress the
   AWS Load Balancer Controller serves. The **Load balancer** section shows the
   load balancer's type and state and, per port, its targets by state, the
   unhealthy ones named by pod or node. Compare with the target group's
   **Targets** tab in the EC2 console. The call log shows
   `elbv2:DescribeTargetGroups`, `elbv2:DescribeLoadBalancers` and
   `elbv2:DescribeTargetHealth`, free.
8. Leave the page open past your credentials' lifetime: the charts go on, and
   the log shows no error. Then break the profile name in a copy of the
   kubeconfig: Cluster Settings → Cloud shows the profile and your
   credential command's error.

**GKE:**

1. Cluster Settings → Cloud says GKE, the project and the account.
2. On **Control plane**, choose **1 h**. If the cluster's control-plane metrics
   are on, the charts fill from Cloud Monitoring, scheduler included. If they
   are off, the page shows the `gcloud container clusters update … --monitoring=…`
   command and what it costs: do not run it unless you mean to.
3. Preferences → Cloud shows `container.clusters.get` and
   `monitoring.prometheus.query` with their series counts.
4. Checks and Upgrade preflight as for EKS: release channel, paused upgrades,
   support dates, node pools, the pod range; the deprecation insights.
5. Open the details of a Service with container-native load balancing (a
   `cloud.google.com/neg-status` annotation) and of a GCE Ingress. The **Load
   balancer** section shows each network endpoint group or backend with its
   endpoints' health; compare with the backend service in the console.

**Send back:**

- screenshots of Control plane on 1 h and 24 h, Cluster Settings → Cloud,
  Preferences → Cloud (the inventory and the log), the Checks findings
  about the cloud, and a **Load balancer** section;
- the lines of the main log that start with `[CLOUD]`, `[CONTROL-PLANE]` and
  `[LOAD-BALANCERS]`;
- anything that differs from the console, and any message you did not
  understand.

Before sharing, look over the screenshots for account ids and cluster names
you would rather keep inside work.
