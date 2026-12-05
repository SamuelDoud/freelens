# Timeline

The details of a Deployment, StatefulSet, DaemonSet, CronJob, Pod or Namespace
have a **Timeline**: one list, newest first, of what changed and what went
wrong around the object, so that "payments rolled to image v2.14 18 minutes
before the first OOM kill" is one look away.

## What it shows

| Kind             | From                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rollout`        | the revisions a workload keeps (a Deployment's ReplicaSets, a StatefulSet's or DaemonSet's ControllerRevisions), each with what changed in the pod template: images, env and envFrom, resources, command and args, a restart; the Jobs a CronJob started and how they ended; a rollout that stalled or a workload that is not available |
| `scale`          | writes to the replicas by `kubectl scale`, an edit or an autoscaler, an autoscaler's last scale and its conditions, `ScalingReplicaSet` and `SuccessfulRescale` events                                                                                                                                                                  |
| `helm`           | the revisions of the Helm release the workload belongs to, from the labels of its release Secrets                                                                                                                                                                                                                                       |
| `change`         | Freelens change records: who, what, the dry run's verdict and the outcome (see [change records](change-records.md))                                                                                                                                                                                                                     |
| `config`         | writes to the data of the ConfigMaps and Secrets the pods use, with the field manager that wrote them                                                                                                                                                                                                                                   |
| `restart`, `oom` | the last termination of each container of the workload's pods: reason, exit code, time                                                                                                                                                                                                                                                  |
| `event`          | Warning events about the object, its ReplicaSets, Jobs and pods, and its own Normal events                                                                                                                                                                                                                                              |
| `node`           | the nodes its pods run on: not ready, under memory, disk or PID pressure, cordoned                                                                                                                                                                                                                                                      |
| `created`        | objects created in the window                                                                                                                                                                                                                                                                                                           |

A pod's timeline also has the rollouts, scaling and Helm releases of the
workload that owns it. A namespace's timeline has all of the above for every
workload in it, and the writes to any of its ConfigMaps and Secrets.

Repeats are folded: the same event, restart or OOM kill on pods of one workload
is one line at its first occurrence, with how many there were. Above the list,
a line names the first problem and the change that came last before it.

The window is 1 hour, 6 hours, 24 hours or 7 days, and the kind buttons show
only the kinds you pick. A line with more to say opens: the diff of a rollout,
the members of a folded line, a change record's dry run and diff. A Helm
revision opens with its chart version and the paths of the values that
changed since the revision before it: Freelens reads and decodes that one
release only when you open it, and never shows the values themselves.

## What the cluster keeps

Without the Freelens server, the timeline reads only what the cluster keeps, on
demand, when the details open:

- Kubernetes keeps Events for an hour by default (the API server's
  `--event-ttl`). An older problem shows only through what remains: a
  container's last termination, a condition.
- A container's status keeps its **last** termination only. Its restart count
  says how many there were.
- A workload keeps as many revisions as its `revisionHistoryLimit`. A rollback
  shows at the time of the last write to the template, as the revision it
  brought back is older.
- `managedFields` keep each field manager's last write only.
- Helm releases stored in ConfigMaps (the `configmap` driver) are not read.

The line under the list says what was read and how far back it reaches, and
which sources you may not read.

## With the Freelens server

When the cluster uses the in-cluster Freelens server, its recorder keeps a
fuller history. The timeline asks the server for the window as well and merges
both, each entry once; the line under the list says since when the server's
history reaches. When the server has more entries for the window than one
answer holds (2,000), the line says that only the newest are read and how far
back they reach. When the server does not answer, the timeline shows what the
cluster keeps.

## Costs

Everything is read when the details open, never watched, and only for that
object: the workload, its revisions and pods by label selector, the Events of
the namespace that are warnings, the ConfigMaps and Secrets it references
(their metadata only), and up to ten of the nodes its pods run on. Lists are
read in pages and capped, closing the details stops the requests, and the list
renders only the lines on screen. Secrets are read as metadata: no value, and
no key, reaches the timeline.

The API server lists Events in the order of their names, not of time, so in a
namespace with more warnings than the timeline reads, the cut can fall
anywhere; the line under the list then says it read only the first of them. A
workload's timeline makes up for it by asking for the warnings of its pods,
those that restarted first.

Every list the timeline reads has a cap, and a list that stopped at its cap is
named in the line under the list ("only the first 2000 ReplicaSets read", "only
the first 500 change records read"), so that a missing entry is not taken for
a change that did not happen. A revision whose pod template was not read says
"the diff was not read", not "no change". The change records of one object are
asked of the cluster by label, so a namespace with many records does not hide
them; the records of a workload's pods are read from the namespace's list and
are subject to its cap. A user who may not get the Namespace itself still gets
the namespace's timeline, with the Namespace listed as not read.

## From a finding

**What changed before this** on a finding, in an object's details or on the
Checks page, opens the timeline of the object (or of its namespace, for a kind
without a timeline) ending at the time of the finding, such as when the
container was killed. **until …** above the list goes back to now.

## For AI agents

The AI chat has a read-only tool, `recent_changes(kind, namespace, name,
windowMinutes)`, available without "Allow changes". Without a name it reads the
whole namespace. It answers with plain text: what was read, the first problem
and the changes that came just before it, then the most relevant entries
oldest first, capped. The agent is told to call it first when something broke.
