# Cluster permissions and loading

Freelens asks a cluster what you may do when it connects, and loads each list
in the cheapest way your permissions allow. You do not need to be a cluster
admin for a large cluster to load quickly.

## What Freelens asks

- Whether you may list and watch every resource in all namespaces. A cluster
  admin may, and nothing more is asked.
- Otherwise, which kinds you may list and watch in all namespaces at once.
  When the cluster can tell your rules in full, as plain RBAC can, a single
  SelfSubjectRulesReview answers for every kind: it asks for the rules of a
  namespace that cannot exist, which are the rules of your
  ClusterRoleBindings alone, and RBAC grants a request across all namespaces
  only through those. When the cluster cannot tell its rules in full, as with
  an authorization webhook, each namespaced kind gets a SelfSubjectAccessReview
  for listing and one for watching across all namespaces, a few at a time.

- Unless you may list everything in all namespaces, what each namespace lets
  you list: one SelfSubjectRulesReview of every namespace, a few at a time.
  Namespaces that allow the same kinds share one answer, so that a cluster with
  thousands of namespaces and a few kinds of grants stays small. An authorizer
  that cannot answer such a review in full, such as a webhook, makes every
  namespace allow everything: the reviews then stop at the first one, with one
  warning in the log rather than one per namespace.

The answers are saved on disk for each context, user and API server, like the
rest of what the connection learns: the next connection starts from them and
asks the cluster again in the background.

## How a list loads

- A kind you may list in all namespaces is listed with one paginated request
  for the whole cluster, and a kind you may watch in all namespaces is watched
  with one request.
- A kind you may only see namespace by namespace is listed and watched
  namespace by namespace.

A kind is not listed in a namespace that is known to refuse it, either because
the review of that namespace left it out or because the API server refused it
once: such a namespace is skipped by every later list, watch and background
check, is not reported as a failure, and is tried again after ten minutes or
when your permissions change. What is not known is allowed, so a namespace the
review did not cover, or a kind installed since, is simply asked.

So a user bound across the cluster to the built-in `view` ClusterRole, which
leaves out Secrets, loads Pods, Deployments and every other kind it covers as
an admin does, and only Secrets namespace by namespace.

## When you may not list namespaces

Freelens finds your namespaces by listing them. When the cluster refuses and
you have named none in the cluster's settings, no namespaced kind can be shown,
and the Workloads overview says so instead of staying empty: "You may not list
namespaces in this cluster", with a button to the settings where you name the
namespaces you can use. Cluster-wide kinds such as Nodes still load.

## Watches of single namespaces

A cluster keeps at most 150 watches of single namespaces open at once, and
they go to the lists on screen. The background checks, the kinds a list only
reads from (such as the events behind the pods' status), and a list you left
that is kept loaded for a while take none: their namespaces are listed again
periodically instead, and a list you open watches them at once. A namespace
past the limit is listed again too. Such a namespace is listed every 30
seconds, or less often when there are many, so that the cluster gets at most
five of these lists a second for the screen and five for the background, paced
apart. Every list still loads every namespace and stays complete; a change in
a namespace without a watch shows at its next list instead of at once. The
Checks page says how many namespace lists of the checks refresh this way, and
how often, as their findings lag by as much, and the header of a list says the
same when its namespaces lag. All this matters only to a user who may see some
kinds just namespace by namespace.

The lists that a load makes namespace by namespace share one rate in a cluster,
whatever the number of kinds that load at once: 25 a second for the lists on
screen and 10 a second for the background, never more than 16 in flight, those
on screen first. A store that comes on screen while its load waits moves to the
faster lane. With a thousand namespaces the first read of every kind for the
background checks therefore takes a long time, and the Checks page says how
many namespace lists it has read of the total. The first list of each namespace
without a watch comes at a random time within its interval, so that they do
not arrive together.

The limit exists because the window sends at most 256 requests at a time over
the connection of a cluster, and queues the others until one ends. A watch
does not end, so without a limit the watches of such a user took every slot,
and the cluster's lists waited behind them for good.

## One connection for each cluster

Each cluster's view reaches the Freelens proxy over a connection of its own.
The proxy gives the window and each cluster's view a certificate for its own
host only; with one certificate for all of them, the window shared a single
connection between all clusters, and one cluster that held all of its
requests left every other cluster's view blank. Now a cluster that opens many
requests slows down only itself, in a multiview as anywhere else.

## When a cluster cannot authenticate

A cluster whose credentials are refused (a 401 or 403), or whose login plugin
times out because it waits for you, is tried again after a minute, then five
minutes, and then not again until you reconnect: a plugin that opens a browser
tab at every attempt would pile them up. A credential plugin that fails
outright, for example when its network is down, fails as fast as it is asked,
so it is tried again at every 30 second round instead, every five minutes
after twenty failures in a row, and never paused; the connection message says
when the next attempt is. Coming back to the Freelens window also tries a
cluster that waits out one of these pauses at once, at most once in 30 seconds,
and a cluster paused after refused credentials only when it uses a login
plugin.

## For extensions

`isGlobalWatchEnabled()` and `isGlobalListEnabled()` of a store's cluster
context, called without an argument, say whether the user may watch or list
every namespaced kind in all namespaces at once. Called with a kind's group and
resource name (`{ group: "apps", apiName: "deployments" }`, the group empty
for the core group), they answer for that kind.
