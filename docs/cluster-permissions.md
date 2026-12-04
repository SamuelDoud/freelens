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

The answers are saved on disk for each context, user and API server, like the
rest of what the connection learns: the next connection starts from them and
asks the cluster again in the background.

## How a list loads

- A kind you may list in all namespaces is listed with one paginated request
  for the whole cluster, and a kind you may watch in all namespaces is watched
  with one request.
- A kind you may only see namespace by namespace is listed and watched
  namespace by namespace.

So a user bound across the cluster to the built-in `view` ClusterRole, which
leaves out Secrets, loads Pods, Deployments and every other kind it covers as
an admin does, and only Secrets namespace by namespace.

## Watches of single namespaces

A cluster keeps at most 100 watches of single namespaces open at once, over
all its lists and the background checks. A namespace past them is listed again
every 30 seconds instead, or less often when there are many such namespaces,
so that the cluster gets at most ten of these lists a second. Every list still
loads every namespace and stays complete; a change in a namespace without a
watch shows at its next list instead of at once. The limit matters only to a
user who may see many namespaces, each on its own.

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

## For extensions

`isGlobalWatchEnabled()` and `isGlobalListEnabled()` of a store's cluster
context, called without an argument, say whether the user may watch or list
every namespaced kind in all namespaces at once. Called with a kind's group and
resource name (`{ group: "apps", apiName: "deployments" }`, the group empty
for the core group), they answer for that kind.
