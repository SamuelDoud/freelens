# Multiviews

A multiview shows several clusters at once. It is pinned to the cluster bar
and opened like a cluster. Its default layout, **Combined**, lists the objects
of all its clusters together in one view, with a **Cluster** filter that works
like the namespace filter.

## Creating one

Any of these opens the settings of a new multiview:

- **New multiview** in the header of the Catalog;
- the **+** at the end of the cluster bar, then **New multiview**;
- **Add to multiview** on a cluster's menu, in the Catalog or on the cluster
  bar, then **New multiview with it**: the new multiview starts with that
  cluster. The same menu item adds the cluster to an existing multiview;
- **File → New Multiview…**.

The settings page has:

- **Name.**
- **Layout,** picked from small drawings of each:
  - **Combined:** one list of the objects of all the clusters, with a Cluster
    column and a Cluster filter. Details and actions open in the object's own
    cluster.
  - **Side by side**, **Stacked** and **Grid:** each cluster's own view in a
    pane of its own.
- **Clusters:** the clusters picked, in order, with arrows to move them up and
  down, and below them every other cluster, with a search box. Combined lists
  the Cluster filter in this order; the other layouts place the panes in it.
- **Icon text** and **background** of its icon on the cluster bar.

A new multiview is pinned to the cluster bar when it is created. A multiview
with no clusters says how to add them. The pencil next to its name, at the
bottom left of a Combined multiview or in the title of the first pane of the
others, opens its settings again.

## Combined

The left column lists the kinds the Combined view shows: Pods, Deployments,
Stateful Sets, Daemon Sets, Replica Sets, Jobs, Cron Jobs, Nodes, Namespaces,
Events, and **Checks**, the findings of the checks of every cluster in one
list. Each list has the columns of the kind's own list, plus **Cluster**,
which sorts and is searched like the others.

- **Cluster filter:** all clusters, one, or several with the modifier key held
  (Ctrl, or ⌘ on macOS), exactly as the namespace filter selects namespaces.
- **Namespace filter:** the namespaces of every cluster listed. A namespace
  picked applies to every cluster that has it.
- **Search** looks in the name, the namespace, the cluster and the columns.

Each multiview remembers its kind and the two filters.

A row opens the object's details in a pane beside the list. The pane is the
object's own cluster's view: its details, its timeline, its menu, logs,
terminal, edit and every change act on that cluster, through that cluster's
connection and permissions, and every change goes through that cluster's
locks, dry run, conflict check and change records. The row menu also has
**Open in _cluster_**, which opens the kind's list in that cluster's own view.
The Combined lists select no rows: an action applies to one object of one
cluster at a time.

For everything else, **Everything else, per cluster** in the left column opens
a cluster's own view in the pane, with its full sidebar.

Above the list, one chip per cluster says how many objects it lists, whether
it is still loading, what failed, or that it is disconnected, with
**Connect**. A cluster that is connected but does not answer reads
"connecting…" and is muted, never "0": a count means the cluster answered. A
failure shows until the kind loads again without one, then the chip returns to
its count. A cluster that is slow, unreachable or disconnected holds up none
of the others: each cluster's frame starts once the page of the one before it
has loaded, whether or not that cluster connects.

## AI chat

The robot in the top bar opens, in a Combined multiview, a chat in a window of
its own that covers the multiview's clusters, with the multiview's skills.
Each of its tools takes the cluster it reads or changes as `cluster`, one of
the multiview's, and runs in that cluster's frame, with that cluster's
connection and permissions; `list_clusters` names them. A call that names no
cluster is answered with the question which one. The tools that drive a
cluster's own view (open a view, show details, select namespaces, search)
are not offered there, since no cluster's own view is shown. A chat opened in
the dock of the pane beside the list is that cluster's chat.

## Duplicates

Two catalog entries for the same cluster and the same user (two kubeconfig
files with the same credentials, say) are never connected at once, anywhere:

- Opening the second one shows **Switch to _first_** and **Disconnect _first_
  and connect this one**, which does both in one click. The first one's view
  then says why it disconnected and offers the same two the other way around.
- In a multiview, the second of two such clusters is not connected. The
  multiview asks once: "_a_ and _b_ are the same cluster and user. Use _a_ here
  and disconnect _b_?", with a button for each choice; the one not used leaves
  the multiview. When one of them is connected already, that is the one used.
- A cluster of a multiview that is the same cluster and user as an entry
  connected outside it gets **Disconnect _other_ and connect _cluster_**.
- The settings page warns about such a pair as soon as both have been
  connected once, because each cluster keeps the fingerprint of its last
  connection. The fingerprint is kept with the server and the user the entry
  had then: when the kubeconfig now points the entry at another server or
  user, it is forgotten, and learned again at the next connection.

The same cluster as a **different user**, such as an admin and a viewer, is
not a duplicate: both connect, and a Combined view lists both, each under its
own name in the Cluster filter and the Cluster column. A Combined view never
lists the same object twice because of duplicate entries.

A cluster is told apart by the UID of its `kube-system` namespace and a user
by the API server's own answer to who they are. The check waits at most five
seconds: a cluster that does not answer in time is connected anyway, so a slow
cluster never holds a connection back, and a duplicate may get through in that
case. Disconnecting while the check runs ends the connection attempt, and the
entry can be connected again.

## How Combined works

Freelens renders each cluster in a frame of its own, with its own connection,
permissions and stores, by default in a process of its own. Combined keeps
that, and adds a merged list on top:

- Each cluster's frame, kept running but not shown, reads the kind through its
  own stores and watches, and sends the root window **compact rows**: the
  values of the columns, not the objects. After the first batch it sends only
  the rows of objects that changed and the ids of those removed, at most twice
  a second. A Pods row is the same compact row as the rows service's.
- The root window keeps the rows of each cluster apart, merges them into one
  array when any changed (at most four times a second), and shows them in the
  same virtualized list, header, filters, column settings and search as the
  other lists. A disconnected cluster's rows leave the list; a slow cluster's
  frame works in its own process and holds up neither the window nor the other
  clusters.
- Opening a row asks that row's cluster's frame to show the object, and shows
  that frame in the pane. The frame loads the object from its own store, so
  the details, the menu and the dock are those of the cluster's own view, and
  every action goes through the cluster's own change pipeline.

The trade-offs of this design:

- Each kind's Combined columns are a compact version of its list's columns:
  values that need the whole object or another store, such as live metrics or
  links to owners, are left out.
- Details open beside the list, never under the row, whatever the preference
  for details under the row says: they are another frame's.
- Each cluster's frame holds its objects as it would on its own; the rows add
  little on top. Opening a cluster's own lists in the pane shares those
  stores rather than loading a second copy.
- The kinds of the left column are the ones the Combined view lists. A kind
  not among them is opened per cluster.

## When a view stops responding

Every cluster view, alone or in a multiview, runs in its own process. When one
does not answer for 30 seconds, a notice on its view says so and offers
**Reload view** or **Keep waiting**. A view that is busy with a long task
answers again by itself and the notice goes away; Freelens never reloads a view
on its own, so a task is not ended without a click.

**Reload view** ends the view's process, and Freelens replaces the view as it
does after a crash; the cluster stays connected. When other views share the
process, the whole window is reloaded instead. A view is judged only while the
window is shown, and the count starts again after the computer has been asleep.
