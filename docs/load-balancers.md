# Load balancers

Freelens tells why a load balancer is unhealthy: a Service of type
LoadBalancer, an Ingress or a Gateway. It works it out from the cluster's own
objects on any cluster, and on EKS and GKE it also reads the cloud load
balancer's state and the health of each of its targets.

Nothing of it shows on a cluster or an object without a load balancer, and no
list gets a column for it.

## Where it shows

- **In the details** of a Service of type LoadBalancer, of an Ingress and of a
  Gateway: a **Load balancer** section, after the object's own details. Its
  first line is the verdict (**Healthy**, **Pending 14 min**, **No ready
  endpoints**, **Unhealthy: 0 of 3 targets healthy**…), then what explains it.
  It reads what it needs when it opens and every 30 seconds while it stays
  open; **Refresh** reads at once.
- **On the [Checks](checks.md) page**, in the **Load balancers** group.
- **On the [Traffic Map](traffic-map.md)**, while it is on: an **LB** badge in
  the colour of the verdict on a LoadBalancer Service, a Gateway and an
  Ingress.
- **In the AI chat**, as the `load_balancer_health` tool.

## What the section says

| Row            | What it tells                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Address        | The address, and what gave it when the object says: MetalLB with its pool and the node that announces it in layer 2, kube-vip with its node, a class, the cloud     |
| Why            | For an address that is pending, why: see below                                                                                                                      |
| Traffic policy | With `externalTrafficPolicy: Local`, on how many nodes a ready endpoint runs, and that the others fail the health check on `healthCheckNodePort`                    |
| Endpoints      | Ready, not ready and terminating endpoints, from the Service's EndpointSlices                                                                                       |
| Health check   | Pods that fail the load balancer's readiness gate (AWS Load Balancer Controller, GKE container-native load balancing), with the gate's reason                       |
| Ports          | Each port and its target, and a named target port no pod declares                                                                                                   |
| Cloud          | On EKS and GKE: the load balancer's type and state, and per target group or backend the targets by state, the unhealthy ones by pod or node with the cloud's reason |
| Events         | The object's events of the last hour, warnings first                                                                                                                |

An Ingress also shows its controller and the controller's Service, found by the
address the controller publishes, with that Service's verdict. A Gateway shows
its `Accepted` and `Programmed` conditions, its listeners' problems, the routes
it refuses or whose backends do not resolve, and the Service that carries its
traffic in the cluster, found by the labels the controllers give it
(`gateway.networking.k8s.io/gateway-name`, Envoy Gateway's
`gateway.envoyproxy.io/owning-gateway-name`, Cilium's
`io.cilium.gateway/owning-gateway`) or by its address.

With the Local traffic policy, a node without a ready endpoint answers 503 on
the health-check port, and the load balancer sends it nothing: that is how the
policy works. The section shows such a node's unhealthy target in grey, as
expected, and counts only the others as unhealthy.

## Why an address is pending

From the cluster's objects, the first of these that holds:

1. The Service's `loadBalancerClass` names a class no installed controller
   handles.
2. No load-balancer implementation is installed (MetalLB, kube-vip, Cilium LB
   IPAM, k3s ServiceLB, a cloud controller), and no LoadBalancer Service has an
   address.
3. MetalLB: the Service asks for a pool that does not exist, for an address in
   no pool, or for an address another Service holds without the same
   `metallb.io/allow-shared-ip` key; no pool assigns addresses on its own to
   its namespace; or the pools it may use are full.
4. Cilium LB IPAM: the condition it sets on the Service, as it is.
5. k3s ServiceLB: its pods cannot run on any node, with the scheduler's reason.

When none holds, the section says so and shows the Service's events, where the
controller says why (`AllocationFailed`, `SyncLoadBalancerFailed`,
`FailedDeployModel`…).

The node that announces an address in MetalLB's layer 2 mode is read from the
`metallb.io/node` label of its ServiceL2Status, and only a node of the cluster
counts: the status's own `node` field can name a node that no longer announces
it.

## Checks

| Check                                                        | Finds                                                                                                                             | Severity                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Load balancer has no address                                 | A LoadBalancer Service without an address for more than five minutes, with why                                                    | warning                         |
| Load-balancer address pool is running out                    | A MetalLB pool with no free address (naming the Services that wait for one), or fewer than two, or fewer than a tenth of its size | warning, info                   |
| Load balancer traffic reaches a node that drops it           | The node that announces the address is not Ready, or, with the Local policy, runs no ready pod of the Service                     | critical                        |
| Pods fail the load balancer's health check                   | Pods whose load-balancer readiness gate has been false for more than two minutes                                                  | warning, critical when all fail |
| Cloud load balancer has unhealthy targets                    | From the cloud: no healthy target, or some unhealthy that the Local policy does not explain                                       | critical, warning               |
| Cloud load balancer is failed or impaired                    | From the cloud: a load balancer AWS reports as `failed` or `active_impaired`                                                      | critical, warning               |
| Ingress backend unhealthy on Google Cloud                    | A backend that GKE's Ingress controller reports as UNHEALTHY in `ingress.kubernetes.io/backends`                                  | warning, critical when all are  |
| Load balancer port names a container port no pod has         | A LoadBalancer Service's named `targetPort` that no pod it selects declares                                                       | warning                         |
| Ingress sends to a port its Service does not have            | A path whose port, by number or name, its Service lacks                                                                           | warning                         |
| Gateway not accepted or not programmed                       | `Accepted` or `Programmed` false for more than two minutes                                                                        | critical                        |
| Gateway listener has problems                                | A listener not programmed or accepted, with references that do not resolve, or in conflict, for more than two minutes             | warning                         |
| Route refused by its Gateway, or its backends do not resolve | A route's `Accepted` or `ResolvedRefs` false for a parent Gateway, for more than two minutes                                      | warning                         |

A condition counts only when the controller reported it for the object's
current generation.

The checks **Service selects no pods** and **Service has pods, none of them
ready** are critical rather than warnings for a LoadBalancer Service that has an
address: the traffic that comes to it from outside the cluster is dropped.

The checks read the MetalLB, Gateway API and AWS Load Balancer Controller kinds
only on a cluster that serves them; on any other they load nothing new.

## The cloud

On EKS and GKE, with [cloud integration](cloud-integration.md) on and
credentials tied to the cluster, Freelens reads the load balancer from the
cloud with free describe calls, through the same rules as every other cloud
call: only the tied credentials, after the cluster's identity is proven, from
the read-only list of operations, counted and logged in Preferences → Cloud.
**Load balancer health** in Preferences → Cloud turns it off.

**Finding the load balancer** never lists the account's load balancers:

- **AWS Load Balancer Controller:** the target groups of the Service's or the
  Ingress's TargetGroupBindings. Freelens reads a target group only when its
  ARN is of the cluster's own account and region.
- **In-tree (cloud-provider-aws):** the name Kubernetes gives the load balancer
  of a Service (`a` and the Service's UID without dashes, cut to 32
  characters); a Classic Load Balancer, or a Network Load Balancer with
  `service.beta.kubernetes.io/aws-load-balancer-type: nlb`.
- **Otherwise on AWS:** the name in the address's DNS name.
- A load balancer found by its name is read only when its tags name the
  cluster (`kubernetes.io/cluster/<name>` or `elbv2.k8s.aws/cluster`), and the
  Service when they name one.
- **GKE:** the network endpoint groups of a Service's
  `cloud.google.com/neg-status`, the backend services of an Ingress's
  `ingress.kubernetes.io/backends`, of a Gateway's
  `networking.gke.io/backend-services` and of a Service's
  `service.kubernetes.io/backend-service`.

**Targets** are shown as the pods and nodes of the cluster: an IP target by
the endpoint with that address, an instance by the node whose `providerID`
names it, a GCP instance by the node of that name. A target that is neither is
counted, not named, and instance ids are never shown or sent to an AI model.

**What it costs.** The calls are free; still, Freelens keeps them few:

- **The details and the AI tool** read one object's load balancer: at most 10
  calls, kept for 30 seconds, read again every 30 seconds while the details
  stay open. A target group's settings and a backend service's groups are kept
  for an hour.
- **The checks** read in the background only the load balancers whose objects
  already look wrong in the cluster: an address that is pending, endpoints
  missing or not ready, a readiness gate failing, traffic dropped at an
  announcer. A healthy cluster makes no call for them. At most 50 calls every
  10 minutes, the objects read longest ago first; with tied AWS or Google
  Cloud credentials only.
- At most two calls at a time for a cluster, and one started every 200 ms.
  When the cloud throttles the calls, the next try waits five minutes.

**Permissions**, all read-only:

- **AWS:** `elasticloadbalancing:DescribeLoadBalancers`,
  `elasticloadbalancing:DescribeTargetGroups`,
  `elasticloadbalancing:DescribeTargetHealth`,
  `elasticloadbalancing:DescribeListeners`,
  `elasticloadbalancing:DescribeTags` and
  `elasticloadbalancing:DescribeInstanceHealth`, on `"Resource": "*"`.
- **Google Cloud:** `compute.networkEndpointGroups.get`,
  `compute.backendServices.get` and `compute.regionBackendServices.get`, which
  `roles/compute.viewer` has.
- **Kubernetes:** to list Services, EndpointSlices and Events; where the
  cluster serves them, MetalLB's `ipaddresspools` and `servicel2statuses`, the
  AWS Load Balancer Controller's `targetgroupbindings` and the Gateway API's
  kinds. A list you may not read leaves its part out and the section says so.

## AI chat

`load_balancer_health(kind, namespace, name)`, for a Service, an Ingress or a
Gateway, gives the section as text: the verdict first, then each row. It reads
the cloud by the same rules and budget as the details. It is read-only, and its
text is at most 8 KB.
