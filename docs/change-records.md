# Change records, locks and dry runs

Every change Freelens makes to a cluster, whether you make it in a view or an
AI agent makes it after you let it, goes the same way:

1. Freelens looks for a **lock** someone else holds on the object, and if there
   is one, says who holds it and why, and asks you whether to go ahead.
2. It tries the change in a **dry run** (`dryRun=All`), so that the cluster's
   admission policies and webhooks say what they would do, and shows you the
   verdict and the diff before you confirm.
3. It makes the change with the **resourceVersion** you saw. When the object
   changed in the meantime, it reads it again, shows the change on top of what
   is there now, and asks you again.
4. It **records** the change: always on your computer, and in the cluster too
   when the cluster can hold the records.

## What is recorded

A record says:

- who made the change: the Kubernetes user as the API server sees it (from a
  `SelfSubjectReview`), or, when the API server does not say, the user of the
  kubeconfig's context, marked as such;
- how: from the Freelens UI, or by an AI agent, with the agent (Claude Code,
  Codex, Muse, an OpenAI-compatible server), its model, the Freelens tool it
  called and the chat it proposed the change in;
- who approved it and when: the Kubernetes user, as above. For a change made
  in a view that is the user who confirmed it; for an agent's change it is the
  user who approved it in the chat, or who ticked **Allow changes** without
  asking for each change, which the record says;
- what: the object (API version, kind, namespace, name, uid), the action
  (scale, restart, edit, patch, delete, cordon, drain, Helm install, …), a
  sentence that describes it, and a unified diff of the object's YAML;
- what the dry run said (allowed, denied, unavailable or skipped) and the
  outcome (succeeded, failed, conflict or cancelled), with the object's new
  resourceVersion;
- when it started and finished.

The values of Secrets never appear in a diff: a changed value shows as
`<redacted, old value>` and `<redacted, new value>`. A diff is cut when it is
long. The prompts of an AI chat are not recorded.

### What is not recorded

Freelens records what it changes itself: from its views and dialogs, its
editor, its create dock, its Helm views and its AI chat. It cannot see the
commands typed in its terminal, nor anything done with `kubectl`, Helm or any
other tool, nor what an extension does without the views of Freelens. The
cluster's audit log is where those show.

## On your computer

Each cluster has a log in the `change-records` folder of your Freelens user
data: one JSON object per line, never rewritten. The **Changes** page of a
cluster, below **Checks** in the sidebar, lists its records newest first, and
filters them by who made them, kind, namespace and outcome. A record opens
with its details and diff. The details of an object start with its latest changes.

### The log is tamper-evident

Each record the log of a cluster gains carries `prevHash`, the SHA-256 of the
line before it in the file, and the first record names `genesis`. Changing,
removing or inserting a line breaks the chain at the record after it. The
**Changes** page checks the chain whenever it loads, and says either that the
log is intact or where it breaks and why.

A line that a crash or a full disk cut is not a record and not tampering: the
next record is chained over it, the page counts it as an incomplete line, and
the log stays intact. A line replaced by something that is not a record still
breaks the chain at the record after it.

A log written before records carried hashes keeps its records as they are and
starts its chain at its end: the first new record hashes the last old line, and
the page counts the older records as without a chain.

The whole file is checked, line by line, whatever its size, and a break names
the line of the file it is on. The first check after Freelens starts, and
every press of **Refresh**, begin at the first line; after that, the records this
computer appends are checked as they come, without reading the file again.

The chain shows that a log was changed by someone who did not rewrite every
record after the change. It does not stop that: whoever can write the file can
rebuild the whole chain, and the newest record is vouched for only by the one
that follows it, so the end of the log can be cut without a trace. For a record
that outlasts your computer, keep the cluster's copy or export to a collector.

**Export JSON lines** writes the records, as the filters show them, to a file
you choose. **Export OpenTelemetry** writes them as an OTLP/JSON logs request
(`ExportLogsServiceRequest`), which an OpenTelemetry collector reads from a
file or takes at its `/v1/logs` endpoint.

The export carries the `freelens.change.*` attributes, and for a change an agent
made the OpenTelemetry GenAI semantic conventions beside them:
`gen_ai.operation.name` (`execute_tool`), `gen_ai.agent.name`,
`gen_ai.request.model`, `gen_ai.conversation.id` (the chat),
`gen_ai.tool.name`, and `gen_ai.provider.name` for the agents of Anthropic
(`anthropic`) and OpenAI (`openai`), which the conventions name. The GenAI
conventions are still in development, so their names may change.

## In the cluster

Without anything installed, a change also shows as an `events.k8s.io/v1`
Event on the object it changed, with the reason `FreelensChange`, the action,
and a note that names who made it and the record. Anyone looking at the object
in any tool sees it. Events expire after the time the API server keeps them,
an hour by default.

To keep the records in the cluster for your whole team, install the change
records: **Install change records in this cluster** on the Changes page shows
the YAML of the bundle and applies it with your credentials, which needs
cluster-admin. The bundle is
[`install-bundle.yaml`](../packages/core/src/features/change-records/common/install-bundle.yaml);
a cluster admin can apply it with `kubectl apply -f` as well. It holds:

- the `ChangeRecord` kind (`changerecords.freelens.app`, version `v1alpha1`),
  namespaced: a record goes in the namespace of the object it is about, and
  the record of a cluster-scoped object (a Node, a Namespace) in the namespace
  the settings name. `kubectl get changerecords -A` lists them with their
  actor, agent, action, target and outcome;
- two ClusterRoles that the built-in roles aggregate: whoever has `view` may
  read the records, and whoever has `edit` may write them, write Events, and
  take the Leases that lock objects. A team needs no RBAC of its own. Note
  that `edit` in a namespace then also allows writing any Lease there;
- the ConfigMap `kube-public/freelens-change-records` with the settings all
  Freelens clients share: `retentionDays` (30 unless set) and
  `clusterScopedNamespace` (`default` unless set), with a Role that lets every
  authenticated user read it.

Once the kind exists, every Freelens client records its changes there, unless
its user turns off **Record changes in the cluster** on the Changes page. Any
client deletes the records older than the retention, at most once a day each,
so the records do not pile up even when nobody runs a job for it. A record's
age is the time the cluster made it, not the time written inside it. A run
reads the records in pages and deletes at most 2,000 of them, ten a second;
when more are left, the next run is due within the hour. A user who may not
delete them stops after the first refusal in a namespace, and a run that could
not read the records does not count as made.

The requests of a change carry it in their `User-Agent`, for example
`Freelens/<version> (via=agent; agent=claude-code; model=…; record=<id>)`, so
that the cluster's audit log can be matched with the record. The field manager
of the writes is still `Freelens`.

## Dry runs

The confirmation of a change shows what the dry run said, and the diff between
the object and the dry run's result:

- **allowed**: every admission controller, policy (ValidatingAdmissionPolicy,
  Kyverno, Gatekeeper) and webhook let it through;
- **denied**: the message of the one that refused it. A denied change cannot
  be confirmed; for an AI agent, the message goes back to the agent so that it
  can adjust the change;
- **unavailable**: the dry run could not be made, for example because a
  webhook with side effects does not support dry runs. Freelens says so and
  lets you decide;
- **skipped**: Helm operations get no dry run.

A change that has its own dialog shows the dry run there: the scale dialog as
you choose the replicas, the confirmation of a delete, a restart, a drain. A
change that has no confirmation of its own, such as saving in the editor or
cordoning a node, asks nothing more unless something needs your say: someone
else's lock, or an object that changed since you saw it. A dry run that is
denied stops it with the reason.

A diff of more than 5,000 lines is cut there and ends with the number of
changed lines it leaves out. A diff that cannot be made is replaced by a line
saying so; the change itself still goes ahead.

Draining a node cordons it and evicts its pods through the Eviction API, which
respects PodDisruptionBudgets: all pods but those of DaemonSets, mirror pods
and pods that have finished. Its dry run tries the cordon and every eviction.

## Locks

A lock is a `coordination.k8s.io/v1` Lease that says someone is working on
something. **Lock** in the menu and the details of an object takes one for a
while (15 minutes, an hour, four hours, or a time you choose) with a reason:

- on a Namespace, it covers the namespace and everything in it;
- on a Deployment, StatefulSet, DaemonSet, ReplicaSet, CronJob or Job, it
  covers the workload and what it owns: its ReplicaSets, Jobs and Pods;
- on anything else, it covers that object.

The details of a covered object start with who holds the lock, why, since
when and until when; the rows of covered objects in the lists are marked on
their right edge. The **Locks** tab of the Changes page lists the live locks,
with **Extend** and **Release** for yours.

A lock does not stop anyone. When you are about to change a covered object,
Freelens tells you who holds the lock and asks whether to go ahead. An AI agent
never goes ahead on its own: its tool changes nothing and tells it to ask you,
and only when you say so does it try again, which asks for your approval even
in a chat that does not ask for each change.

The locks are read before every change, from the leases in the object's own
namespace (or the settings' namespace for a cluster-scoped object), so a user
who may not list leases cluster-wide still hears about a lock. When the locks
cannot be read at all, for example because the user may not list leases in that
namespace, Freelens says "could not check for locks" and asks the same way, and
an AI agent is refused until you say to go ahead. In a dialog that is its own
confirmation, such as Scale, the first press of the button shows the lock or the
failed check and the button then reads "Scale anyway".

A lock's end is judged by this computer's clock against the time its holder last
renewed it, so the clocks of the people who lock must agree (NTP): a lock is
honoured within its duration of skew, and a computer whose clock runs ahead sees
a lock end early.

A lock ends on its own when its time is up: the lease of a laptop that went to
sleep runs out. While a change is being made, and while an AI agent is about
to change an object, Freelens holds a short lock on it, which it renews and
releases.

The lease of a lock lives in the namespace of the object (a Namespace's own
lease in that namespace; a cluster-scoped object's in the namespace the
settings name). Its name is `freelens-lock-<kind>-<name>`, shortened with a
hash when it would be longer than 63 characters, so that two clients that lock
the same object compete for the same lease. The name has no API group, so
kinds of the same name in two groups (a CRD that reuses a core kind's name, say)
share a lock name. Its labels
(`freelens.app/lock-kind`, `freelens.app/lock-name`, `freelens.app/lock-scope`)
name the target, its annotations the reason and the holder, and its
`holderIdentity` reads like `sam@corp via claude-code on laptop`. Taking or
renewing a lock writes the lease with its resourceVersion, so two clients
cannot both take it.

### Enforcing locks against other tools

To make a lock binding for `kubectl` and every other client too, a team can
run a policy engine. This Kyverno ClusterPolicy is an example to adapt and
test, not something Freelens installs: it denies writes to objects in a
namespace that someone else locked, and to an object someone else locked
directly. It does not follow owner references, so a lock on a Deployment does
not cover its Pods here.

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: respect-freelens-locks
spec:
  validationFailureAction: Enforce
  background: false
  rules:
    - name: deny-writes-under-a-lock
      match:
        any:
          - resources:
              kinds: ["*"]
              namespaces: ["?*"]
              operations: [CREATE, UPDATE, DELETE]
      exclude:
        any:
          - resources:
              kinds: [Lease, Event, ChangeRecord]
      context:
        - name: locks
          apiCall:
            urlPath: "/apis/coordination.k8s.io/v1/namespaces/{{ request.namespace }}/leases?labelSelector=freelens.app/lock=true"
            jmesPath: "items[?time_after(time_add(spec.renewTime, join('', [to_string(spec.leaseDurationSeconds), 's'])), time_now_utc())]"
      validate:
        message: 'Locked in Freelens: {{ locks[0].spec.holderIdentity }} ({{ locks[0].metadata.annotations."freelens.app/lock-reason" }})'
        deny:
          conditions:
            any:
              - key: '{{ locks[?metadata.labels."freelens.app/lock-scope" == ''namespace'' && metadata.annotations."freelens.app/lock-user" != ''{{ request.userInfo.username }}''] | length(@) }}'
                operator: GreaterThan
                value: 0
              - key: '{{ locks[?metadata.labels."freelens.app/lock-kind" == ''{{ request.object.kind || request.oldObject.kind }}'' && metadata.labels."freelens.app/lock-name" == ''{{ request.name }}'' && metadata.annotations."freelens.app/lock-user" != ''{{ request.userInfo.username }}''] | length(@) }}'
                operator: GreaterThan
                value: 0
```

Freelens itself writes with the same identity as the user, so the policy lets
the holder change what they locked, and lets nobody else, Freelens included.
