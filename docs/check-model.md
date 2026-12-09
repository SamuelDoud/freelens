# AI check model

The AI check model reads a cluster's [checks](checks.md) and Warning Events
and writes, with a model of your choice, a digest of the cluster and a
suggested fix for each problem it can fix. It runs only while Freelens is
connected to the cluster, and only on the clusters you turn it on for.

## Turning it on

The **AI check model** strip at the top of the Checks page turns it on for
the cluster. The **AI digest** tab of the Checks page chooses the model: any
source of Preferences → AI (Claude Code, Codex, Muse or an OpenAI-compatible
server) and any of its models. A small, cheap model is enough, and the tab
offers one of the source's when it has one. The choice is the same for every
cluster, and is also the model of the background refreshes of generated
[skills](skills.md). On a source that is paid per use and does not report its
cost (Codex, an OpenAI-compatible server), a model has to be chosen, or the
source needs a token cap in [AI spending](ai-spending.md): without either the
check model does not run.

Once on, it runs:

- on a schedule, every hour by default;
- when the findings change materially, no sooner than ten minutes after its
  last run;
- when you press **Run now**.

## Themes, not instances

A large cluster can have thousands of findings and events that are a handful
of problems. Before the model sees anything, Freelens groups them into
themes: findings of the same check, or events of the same reason, whose
message reads the same once names, numbers, addresses and generated suffixes
are taken out, in the same namespace and for the same workload. A thousand
OOM kills of one Deployment are one theme, with a count, the nodes involved
and three examples.

Grouping runs in the cluster's window a slice at a time, so that a cluster
with a hundred thousand findings does not freeze it, and it keeps only counts
and examples, never the objects. Themes are ranked by severity, count and how
recent they are. A run sends the
model the top themes that are new or changed materially since they were last
analysed: a new theme, a count that moved past the next power of two, or a
severity that changed. The other top themes go along for the digest with what
was found of them before, and the rest are summarised by check. A run in which
nothing changed materially calls no model at all.

Each theme's analysis is kept, by the theme's signature, with the cluster's
local data, so a theme is not analysed again while it stays as it was. The
refresh icon of a theme forgets its analysis, for the next run to analyse it
again.

For a theme of a Deployment, StatefulSet or DaemonSet, the model also gets a
short summary of the workload's spec: its replicas, node selector, affinity
and tolerations, and each container's image, resources and probes. It never
gets the environment, the command or the volumes.

### Caps

Besides the [AI spending](ai-spending.md) limits, which stop background work
first, the check model has its own caps: 8 themes and 40,000 tokens a run,
60 themes and 400,000 tokens a day, and 4 tool calls a run for reading
objects. A run that would take more tokens than a run may use sends fewer
themes; a run that would go past the day's tokens does not start. A run that
is already going is stopped when it has used what a run, or the rest of the
day, allows: the caps count the tokens a run actually used, not only its
estimate, and a run that fails or is stopped counts what it used. The AI
digest tab shows the caps and what today's runs used. "Today" for these caps
is the UTC day, while the spending periods of the [AI spending](ai-spending.md)
limits are in local time. A call that fails is in the usage ledger as "failed",
with the first line of the error.

A run that fails, or whose answer is not the JSON asked for, is not asked for
again at once: after each failure in a row the wait for the next scheduled run
doubles, up to 32 times the interval, and a change of the findings does not
start a run meanwhile. **Run now** always runs, and a successful run ends the
waiting. The status shows when the next run is due.

## The digest

The **AI digest** tab shows the digest of the cluster: what stands out now,
what got worse and what got better since the previous one, with the counts it
was written from. Earlier digests stay in a short history.

Below it, the top themes show with their analysis: what is happening and its
likely cause. The model is told to answer "unknown" rather than pad. A theme it
leaves out or answers "unknown" for shows one line, "The check model gave no
analysis of this theme.", with the finding's message as it is, and no generated
explanation.

## Suggested fixes

When a change would fix a theme, the analysis comes with a suggested fix:
scale the theme's workload, restart it, patch it or each object of the
theme, or delete its Pods for their controller to recreate them. Nothing is
changed until you approve it:

1. **Preview** prepares the change of each object through the change
   pipeline: it reads the object, looks for locks, tries the change in a
   server-side dry run and shows its verdict and diff.
2. **Approve** makes the changes one object at a time, with a precondition on
   each object's version, and shows each object's outcome. A change whose dry
   run was denied is not made; an object that changed since the preview is
   reported as a conflict, to preview again.

Each change is recorded in the [change records](change-records.md) as made by
the Freelens check model, with its model, and approved by you. One fix
changes at most fifty objects.

### What a patch may change

A patch is offered only for Deployments, StatefulSets, DaemonSets,
ReplicaSets, CronJobs, HorizontalPodAutoscalers, PodDisruptionBudgets and
PersistentVolumeClaims, and only where it touches fields that fix capacity,
scheduling and health problems:

- a workload's replicas, update strategy and `minReadySeconds`;
- a container's resources, `image`, `imagePullPolicy` and its probes other
  than `exec`, found by the container's `name`;
- the pod's `nodeSelector`, `affinity`, `topologySpreadConstraints`,
  `tolerations`, `priorityClassName` and `terminationGracePeriodSeconds`;
- a HorizontalPodAutoscaler's min and max replicas, metrics and behavior, a
  PodDisruptionBudget's `minAvailable` and `maxUnavailable`, and a
  PersistentVolumeClaim's storage request.

Setting a field to `null` to remove it is allowed on these paths. A fix that
would change anything else, such as a security context, volumes, a command or
environment, a service account, metadata, patch directives like `$patch`, or
an object of another kind such as a Secret, ConfigMap or RBAC object, is not
offered: the view says "Not offered" with the paths and cannot be previewed.
The fix is not made even when it is right; make that change yourself.

Some fixes are offered with a flag to look at twice: an image change (saying
the image it replaces, and when the new one is not pinned or comes from
another repository), tolerations, a priority class, and scaling to zero.

The check model never makes a change on its own.

## Suggest checks

**Suggest checks** on the AI digest tab sweeps the cluster once and proposes
new checks for it. The model gets a summary rather than the objects: the
kinds and how many objects of each are loaded, the checks that exist, the top
themes, and a few sample objects, which keep their shape but not their data
(no environment values, annotations by key only, and never a Secret or a
ConfigMap). It proposes up to five checks, which Freelens validates and runs
against the cluster as the check editor does. Each shows whether it is valid
and how many findings it gives; **Save to my checks** writes it to your checks
folder, **Share in the cluster** writes it to a ConfigMap of the namespace you
name, and **Edit** opens it in the check editor first.

## What the model is told

Everything read from the cluster reaches the model marked as data that it
must not take instructions from, and Secret values never reach it. That
includes the cluster's name (cut to 100 characters), the titles of its
checks and the previous digest, which the model wrote from cluster text. Its
answer is read as data too: a fix that is not one of the kinds above, or
that would rename an object or change its status, is dropped.
