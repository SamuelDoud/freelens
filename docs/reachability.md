# Reachability

**Network → Reachability** says whether one pod can open a connection to
another under the cluster's network policies, which policies select each side,
and the rule that decides. It also shows the policies that apply to a pod, a
matrix of a namespace's pods and a graph of the flows the policies allow.

It is **off** until you turn it on, with **Turn on** on its page, on the
Network Policies list, or with **Preferences → App → Visualizations →
Reachability**. While it is off it costs nothing beyond its sidebar entry and
the **Check reachability** item of a Pod's menu, which opens the page.

## Can it connect?

Pick the two ends and, optionally, a port and a protocol:

- **Pod:** a namespace, then one of its pods by name;
- **Pod with labels:** a namespace and labels (`app=web, tier=api`), for a pod
  that may not exist yet, or for any pod of a workload;
- **Address:** an IP or a range outside the pods (`203.0.113.7`,
  `10.0.0.0/8`).

Without a port, the answer covers each port the destination's containers
declare. The port is the one on the pod, which for a Service is its
`targetPort`.

The answer is **Allowed** or **Denied**, once per port, with each side:

- the **egress** of the source and the **ingress** of the destination: a
  connection goes through only when both allow it;
- the policies that select that side;
- the rule that decides, or, when none allows it, the reason: the pod is
  selected and so denied by default, and each rule of the policies that select
  it says what it did not match, the port first, then the namespace or the
  pod's labels;
- for a source whose egress is restricted, whether it can still reach the
  cluster DNS on UDP 53.

**Check reachability** on a Pod's menu, and **Check to this pod** or **Check
from this pod** in its details, open the page with that pod as one end.

## What the policies mean

| Kind                                                                                                 | Evaluated                                                                                                                                                                                      | Not evaluated, and said so                                                                                                       |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `NetworkPolicy` (`networking.k8s.io/v1`)                                                             | all of it: pod and namespace selectors, empty selectors, `policyTypes` with the API server's default, `ipBlock` with `except`, ports with `endPort`, named ports resolved on the receiving pod | —                                                                                                                                |
| `AdminNetworkPolicy`, `BaselineAdminNetworkPolicy` (`policy.networking.k8s.io`)                      | subjects, priorities, Allow, Deny and Pass, pod, namespace and network peers, port numbers, ranges and named ports                                                                             | node and domain-name peers; `ClusterNetworkPolicy` is named when served                                                          |
| `CiliumNetworkPolicy`, `CiliumClusterwideNetworkPolicy` (`cilium.io/v2`)                             | endpoint selectors (scoped to the policy's namespace unless they name one), entities, CIDR rules, ports, deny rules, `enableDefaultDeny`                                                       | layer 7 rules (the answer says the connection is allowed at layer 4 and filtered after), FQDN rules, `toServices`, groups, nodes |
| Calico `NetworkPolicy`, `GlobalNetworkPolicy` (`projectcalico.org/v3` or `crd.projectcalico.org/v1`) | selectors, `order`, Allow, Deny, Pass and Log, protocols, nets and ports, the default of `types`                                                                                               | tiers other than the default, host endpoints, HTTP and Service matches, service account selectors                                |

The tiers decide in this order: AdminNetworkPolicies by priority, then the
policies of the namespaces, then the BaselineAdminNetworkPolicy. In the middle
tier, Cilium's deny rules come first, then the rules in Calico's order, where
a Kubernetes NetworkPolicy sits at order 1000; a pod that a policy selects in
a direction is denied what no rule allows. A rule Freelens does not evaluate
never counts as matching, and the answer lists it under **Not evaluated**.

A pod on its node's network is not subject to NetworkPolicy, and an address
outside the pods has no policies of its own. An `ipBlock` is matched against a
pod's IP too, which not every network plugin does; the answer says so when it
decides.

## The answer is what the policies say

Freelens reads the policies, not the network. It finds the network plugin from
the cluster's DaemonSets and says on every answer when the plugin is known not
to enforce NetworkPolicy, as flannel and the Amazon VPC CNI without its policy
agent, or when no plugin it knows was found.

## In a pod's and a policy's details

While reachability is on:

- a Pod's details list the policies that restrict who can reach it and what it
  can reach, with their rules in words;
- a NetworkPolicy's details show the pods it selects, as a count and the first
  names, read with one list by its selector, and its rules in words.

## Namespaces: the flows and the matrix

Add up to five namespaces. Their pods are read once, up to 500 a namespace,
and none are watched.

- **Flows:** a graph of the workloads and the connections the policies allow
  between them, on the ports each arrow names. A green workload is restricted
  by a policy; a grey one is selected by none, so everything is allowed to and
  from it. Connections between two such workloads are left out unless **Open
  flows too** is ticked. **By namespace** draws namespaces instead of
  workloads. Selecting a workload lights its flows and lists the policies that
  restrict it. The graph shows at most 100 workloads, the largest first, and
  600 connections, and says when it shows fewer.
- **Matrix:** the first 50 pods, sources in rows and destinations in columns:
  green allowed, orange allowed on some of the destination's ports, red denied.
  A cell opens its full answer.

Pods of one workload with the same labels, ports and service account answer
alike, so each such group is evaluated once. Both views are computed in a
background worker, again at most once a second when the policies change.

## What it loads

While its page, or a pod's details, is open, and only then:

- it lists and watches the NetworkPolicies, and the AdminNetworkPolicy,
  Cilium and Calico kinds the cluster serves, in every namespace;
- it reads the DaemonSets once, to find the network plugin;
- it reads the cluster DNS pods once (`k8s-app=kube-dns` in `kube-system`);
- it reads the two pods you check, by name, and the pods of the namespaces you
  add.

It never watches Pods. The namespaces' labels come from the list Freelens
already keeps. A policy's details read only the first pods it selects.

## AI chat

While reachability is on, the AI chat has a read-only tool,
`network_reachability(from, to, port, protocol)`, that gives the answer of
**Can it connect?** as text: the verdict, the policies of each side, the
deciding rule or why none allows it, what is not evaluated and whether the
network plugin enforces the policies. An end is `namespace/pod`,
`namespace:app=web` for a pod by its labels, `namespace` for a pod with no
labels, or an address. The tool reads the same objects on demand, also when
the page is closed, and keeps watching the policies for a minute for the
questions that follow. While reachability is off the tool is not offered.
