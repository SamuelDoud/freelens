# Checks

The Checks page of a cluster lists the problems that Freelens finds in the
cluster's objects. A check is a rule over the objects of one or more kinds: a
container that cannot start, a Service whose selector matches no pod, a Secret
whose certificate expires, an Ingress that sends to a Service that does not
exist. Checks only read: running them changes nothing in the cluster.

## Where findings show

- On the **Checks** page, below **Cluster** in the sidebar, grouped by check,
  most severe first. The info icon by a check's title says why the problem
  matters and what usually fixes it; each finding opens the object's details
  when clicked.
- Next to **Checks** in the sidebar, as the number of critical and warning
  findings.
- In the lists: a row whose object has a critical or warning finding is marked
  on its left edge, and the header of the list says how many of the objects it
  shows have one.
- At the top of an object's details; a workload's also lists the findings of
  its pods, and a namespace's those of everything in it.
- In the catalog, in the **Checks** column of each cluster opened since
  Freelens started.

Everywhere but the Checks page, findings show only while the checks run in
the background, which the switch at the top of the page turns off. In the
background, the checks do not load ConfigMaps or Secrets, which can be many
and large: the checks that read them run only while the page is open.

## How often the checks run

While the Checks page is open the checks run again, when objects change, at
most once a second; in the background, at most every thirty seconds. On a
large cluster a run that takes long waits at least three times as long as it
took before the next one, so that the checks never keep the window busy. A
built-in check runs again only when something it read changed since the run
before: the lists it went through, or the time, for a check that looked at
how long something lasted. Otherwise its findings stand as they were, so a
node's heartbeat does not run the checks over every pod again. A
namespace that appears is listed and watched on its own; one that goes away
makes the checks list the namespaces again at most once in thirty seconds.

## Clearing findings

A finding that is known, or already dealt with, can be cleared: from its row
on the Checks page, from the details of its object, or many at once. The
Checks page clears a whole check, or every finding shown, which the severity
and namespace filters narrow down. The details of a Deployment, StatefulSet,
DaemonSet, Job or CronJob clear its findings and those of its pods; the
details of a namespace clear everything in it.

A cleared finding shows again only when it changes. A container killed for its
memory once more is a new finding, as the time it was killed is part of what
identifies it; the same finding with a newer age in its message is not.
**Show cleared** lists the cleared findings the checks still find, to restore
them. Clearing is kept by Freelens for its user, not in the cluster, and is
forgotten after 90 days.

Some findings fade on their own: a container killed for its memory is reported
for a day after it was killed, as Kubernetes keeps a container's last
termination until its next one.

A check that is noisy for a cluster can be turned off from its group, and
turned on again from the **Turned off** list at the end of the page.

## Writing a check

A check of your own is a YAML document with CEL expressions, the language of
Kubernetes ValidatingAdmissionPolicy:

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: namespace-without-team
spec:
  title: Namespace without a team label
  severity: warning
  remedy: Label the namespace with team=<name>, so that alerts reach its owner.
  resources: [Namespace]
  match: '!object.metadata.name.startsWith("kube-")'
  problem: object.metadata.?labels["team"].orValue("") == ""
  message: No team label
```

The format, the variables the expressions see and the usual mistakes are in
the [`write-freelens-check`](../plugins/freelens/skills/write-freelens-check/SKILL.md)
skill, which is written for people and AI agents alike.

**New check** on the Checks page opens an editor that tests the check while
you type: it says what is wrong with it, or which objects it finds and which
it could not evaluate.

**Write a check with AI** asks the AI chat for one. The chat reads the guide,
looks at objects of the cluster, tests its check until it is valid, and puts
it in the editor, where you review it before saving. On a finding, the robot
button asks the chat to explain the finding and how to fix it.

## Sharing checks

- **Your checks** are YAML files in the checks folder of your Freelens user
  data, which **Open folder** opens. They run for every cluster. A file may
  hold several checks, separated by `---`. A team can keep its checks in a Git
  repository and clone it into the folder.
- **Shared in a cluster**: **Share in cluster** in the editor saves the check
  as a ConfigMap labelled `freelens.app/check: "true"`, with the YAML under
  the key `checks.yaml`. Everyone who opens the cluster in Freelens and may
  read ConfigMaps runs it. A ConfigMap made another way, by GitOps say, works
  the same.

The page lists every file and shared ConfigMap, and what is wrong with the
ones that are not valid.

Anyone who may create a ConfigMap in a namespace shares checks that every user
of the cluster runs: share only what you trust the writers of the cluster's
ConfigMaps with. The expressions cannot reach anything but the objects the
check reads, and each check is bounded:

- A check may read at most two million objects of its related kinds, make at
  most two million iterations of the loops of its expressions (`exists`,
  `all`, `map`, `filter`, also over lists the expression builds itself), and
  run for at most half a second, in one run. A check over that is stopped, its
  findings so far are kept, and the Checks page says "stopped" on it. A
  quadratic check, such as every pod compared with every pod, hits the limit
  on a large cluster; ask the related kind a narrower question, or match
  fewer objects.
- A check that is stopped in two runs in a row is paused, for a minute, then
  two, then four, up to half an hour, and the page says "paused" on it. It
  runs normally again once it fits, or when its text changes. A stopped check
  therefore costs half a second of a run, a few times, not of every run.
- Together, the checks of the user get a second and a half of each run; the
  checks that did not fit wait for the next run, first in line.
- At most 20 shared ConfigMaps are read, the oldest first, and the page says
  how many were left out.
- A list or map written out in an expression has at most 100 elements.
- A shared ConfigMap is read up to 64 KiB, a file in the checks folder up to
  1 MiB, and a source holds at most 50 checks. A text over these limits, or
  with more than 50 YAML aliases or deeper than 32 levels, is reported as not
  valid and none of its checks run.
- An expression is at most 5,000 nodes and 64 levels deep.

The cost of a regular expression in `matches` is not bounded.

## Policy reports

When the cluster runs a policy engine such as Kyverno, its audit-mode
violations are findings of a **Policy reports** group, on the Checks page, in
the marks of the lists, at the top of an object's details and in the sidebar
count. Freelens reads two report API groups, each when the cluster serves it,
and nothing when it serves neither:

- `wgpolicyk8s.io`: `PolicyReport` and `ClusterPolicyReport`;
- `openreports.io`: `Report` and `ClusterReport`.

A cluster that serves both is read in both; a violation of the same policy and
rule on the same object is one finding.

A report is about one object, its scope, and the finding is on that object. A
finding says the policy and the rule, then the policy's message. Only results
that are `fail`, `warn` or `error` are findings; `pass` and `skip` results are
only counted, not kept. The severity follows the result:

| Result                                   | Severity |
| ---------------------------------------- | -------- |
| `fail`, policy severity critical or high | critical |
| `fail`, medium or no severity            | warning  |
| `fail`, low or info                      | info     |
| `warn`                                   | warning  |
| `error`: the policy itself failed        | warning  |

The description of a Kyverno ClusterPolicy (the annotation
`policies.kyverno.io/description`) goes with its findings to the AI chat and the
AI check model, which read the findings as they read any other. Messages are
written by whoever writes the policies, so the AI gets them framed as cluster
data, like every finding.

The reports load with the other lists of the checks, in the background too, a
namespace at a time where you may not list them all. A report is read again only
when its resourceVersion changes, so the work follows the reports that change,
not their results. At most 50,000 findings are kept for a cluster: past that the
most severe stay and the group says how many there are. Freelens only reads the
reports; it writes nothing to the cluster.

## Cloud posture

On an EKS or GKE cluster with cloud integration on, the checks also read the
cluster's cloud configuration: an API endpoint open to the internet,
control-plane logs off, Secrets without a key of yours, the Kubernetes
version's support ending or ended, automatic upgrades paused, the platform's
health issues, add-ons degraded or behind, node groups degraded, behind or on
an old image, and few free addresses for pods. They are read in the main
process when the checks start and every six hours while the cluster stays
connected, from free describe calls with the cloud credentials the kubeconfig
uses. Their findings are about the cloud cluster, a node group, an add-on or
a subnet, which have no details to open. **Upgrade preflight** adds the
platform's own upgrade findings: EKS cluster insights and GKE deprecation
insights, with the clients that still call the APIs the upgrade removes. See
[Cloud integration](cloud-integration.md).

## GPUs

On a cluster with GPU nodes, the GPU checks find pods waiting for GPUs,
unhealthy GPUs, GPU nodes without a metrics exporter, pods holding idle GPUs,
XID and memory errors, and throttling. When a GPU counts as idle is set at the
top of the page. See [GPUs](gpus.md#checks).

## Load balancers

A **Load balancers** group finds what keeps traffic from outside the cluster
from its pods: a LoadBalancer Service without an address and why, a MetalLB
address pool running out, traffic dropped at the node that announces an
address, pods failing the load balancer's readiness gate, a named target port
no pod declares, an Ingress port its Service lacks, Gateways, listeners and
routes their controller refuses, and, on EKS and GKE, unhealthy cloud targets
and failed load balancers. See [Load balancers](load-balancers.md).

**Service selects no pods** and **Service has pods, none of them ready** are
critical for a LoadBalancer Service that has an address, whose outside traffic
is dropped, and warnings for any other Service.

## The AI check model

A model of your choice can read the findings as themes, write a digest of the
cluster, suggest fixes you approve, and suggest new checks: see
[AI check model](check-model.md).
