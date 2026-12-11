# Traffic Map

**Network → Traffic Map** draws how traffic enters the cluster: each Gateway
API GatewayClass, its Gateways, their listeners, the routes attached to them
and the Services those routes send to, with the cluster's Ingresses in a lane
of their own beside them. It explains every status condition on the way and
answers which route serves a given host and path.

It is **off** until you turn it on, with **Turn on** on its page, on the list
views of the Gateway API kinds, or with **Preferences → App → Visualizations →
Traffic Map**. While it is off it costs nothing beyond its sidebar entry.

## What it shows

| Lane        | Left to right                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Gateway API | GatewayClass → Gateway → listener (protocol, port, hostname, TLS) → HTTPRoute, GRPCRoute, TLSRoute, TCPRoute, UDPRoute → Service |
| Ingress     | IngressClass → Ingress → rule (host and path) → Service                                                                          |

Each kind is read in the version the cluster's discovery prefers; a kind the
cluster does not serve is left out, and a cluster without the Gateway API shows
its Ingresses only.

Every node and connection has a status: green when all is well, yellow for a
warning, red for an error, grey when nothing is known yet. Select one to see
why. The side panel lists:

- the conditions the controller reports, with what each reason means:
  GatewayClass `Accepted`; Gateway `Accepted` and `Programmed`; listener
  `Accepted`, `Conflicted`, `ResolvedRefs` and `Programmed`, and the attached
  routes it counts; for each parent of a route, `Accepted` and `ResolvedRefs`.
  A condition reported for an older generation of the object says so.
- what Freelens works out from the objects by the rules of the specification,
  which also covers a controller that reports nothing:
  - a route a listener refuses, and why: the route's kind or namespace is not
    in the listener's `allowedRoutes` (`NotAllowedByListeners`), none of its
    hostnames is one the listener takes (`NoMatchingListenerHostname`), it
    names a listener or port the Gateway does not have (`NoMatchingParent`),
    or the Gateway does not exist;
  - a backend in another namespace, with the ReferenceGrant that allows it, or
    `RefNotPermitted` when none does; a listener certificate in another
    namespace without a ReferenceGrant;
  - a Service that does not exist or lacks the port the route names;
  - a rule without a backend;
  - listeners that conflict on a port (`ProtocolConflict`,
    `HostnameConflict`);
  - a rule that never gets a request because an older route on the same
    listener selects the same requests for the same hostname;
  - a Gateway whose GatewayClass does not exist.

  Where the controller's status and these rules disagree, the map follows the
  controller and notes the difference.

A LoadBalancer Service, a Gateway and an Ingress carry an **LB** badge in the
colour of their load balancer's verdict, with the verdict in the side panel:
see [Load balancers](load-balancers.md). The badge uses what is already known
and makes no cloud call; the map reads the LoadBalancer Services and the
Services of the Gateways once when it opens, unless the Services list is
loaded for every namespace.

A route's rules are listed with their matches and backends. **Details** (or a
double-click) opens the object's usual details panel.

A Service shows its endpoints when you select it and choose **Show
endpoints**: ready, not ready or terminating, with their Pods. Freelens reads
them from the Service's EndpointSlices at that moment, one Service at a time.

The third filter in the toolbar shows the endpoints of every Service in view
without selecting each one: **All endpoints**, or **Not-ready endpoints** to
see only the ones that get no traffic. Each Service keeps its ready count in its
notes, and **Show endpoints** on a Service still shows all of its endpoints
over the not-ready view. The namespaces and this choice are remembered for the
cluster. The EndpointSlices are read once per namespace in view, a page at a
time and one namespace after another (ten or more namespaces are read with one
list of the cluster, falling back to the namespaces when the cluster may not be
listed), and are not watched: **Refresh** reads them and the Services again.
Reading stops after 5,000 endpoints with "Showing the first N endpoints"; a
namespace chosen in the namespace filter is then read in full. Each Service
shows at most twenty endpoints and counts the rest, and the cap on the map's
nodes applies. **No endpoints** reads nothing.

## Which route serves this?

The box at the top takes a host, a path with an optional query, a method and
headers (`x-env: canary, user: a`). For each Gateway listener that takes the
host it names the HTTPRoute rule that serves the request and lights its way
through the map, and lists the candidates that lost, with why. The order is the
specification's:

1. on each port, the listener with the most specific hostname;
2. the route whose hostname is most specific: an exact hostname over a
   wildcard, then the longer one;
3. an `Exact` path over a `PathPrefix`, then the longer prefix, then a method
   match, then more header matches, then more query parameter matches;
4. the oldest route, then the first by `namespace/name`;
5. within a route, its first matching rule.

A `PathPrefix` compares whole path elements: `/api` takes `/api/items` but not
`/apis`. The precedence of regular expressions is up to each implementation,
and the answer says when one decides it. A port given with the host
(`shop.example.com:8443`) or by a scheme (`https://`) narrows the answer to
that port. Gateways whose class does not exist or whose controller refuses them
serve nothing and are named as such. The lookup covers HTTPRoutes.

## Large clusters

The map shows at most 300 nodes and 600 connections. Beyond that it shows
"Showing N of M nodes": choose a namespace or a Gateway to see the rest. It
keeps whole routes with their backends, those with problems first, so nothing
shows cut off from the Gateway that serves it. The namespace filter keeps the
Gateways in other namespaces that the namespace's routes attach to.

The layout runs in a background worker and runs again only when the shown
nodes or connections change, not when a status does. The map is rebuilt at
most once a second, however often the watched objects change.

## What it loads

While the page is open, and only then:

- it lists and watches the Gateway API kinds the cluster serves (GatewayClass,
  Gateway, the route kinds, ReferenceGrant), the Ingresses and the
  IngressClasses, in every namespace;
- it reads the Services the routes and Ingresses send to: those of the
  Services list when it is loaded, otherwise by name, or with one list of the
  namespace when it has many of them;
- it reads EndpointSlices only when you expand a Service or choose All or
  Not-ready endpoints, as above;
- it reads the namespaces' labels only when the Namespaces list is already
  loaded, for listeners that select namespaces by label.

It never watches Pods. Closing the page stops the watches and forgets what
was read.

## AI chat

While the Traffic Map is on, the AI chat has a read-only tool,
`gateway_route_for(host, path, method, headers)`, that gives the answer of the
box above as text: the winning route and rule, its backends and whether each
can take traffic, the route's conditions, and the candidates that lost. It
reads the same objects on demand, also when the page is closed, and keeps
watching them for a minute for the questions that follow. While the map is off
the tool is not offered.
