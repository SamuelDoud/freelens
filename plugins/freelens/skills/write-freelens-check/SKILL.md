---
name: write-freelens-check
description: Write a Freelens check, a YAML rule with CEL expressions that Freelens runs over the objects of a Kubernetes cluster and lists on its Checks page, from a description of what to look for. Use when the user wants Freelens to find a kind of problem or policy breach in a cluster (images without a version, pods without probes, objects missing a label, references to objects that do not exist), or wants to fix a check that Freelens reports as invalid. Covers the format, the variables the expressions see, the pitfalls of CEL on Kubernetes objects, and how to test a check before saving it. Not for Freelens extensions; create-extension and port-extension-to-v2 cover those.
license: MIT
compatibility: Needs nothing beyond this file. Inside Freelens, the AI chat's check tools test and propose a check; elsewhere, Freelens validates a check file when it loads it.
---

# Write a Freelens check

A check is a YAML document. Freelens evaluates it for every object of the kinds it names and lists
each object for which it finds a problem on the Checks page, with the check's title, a message and
the remedy. Checks only read: nothing on the cluster changes.

Write exactly one check per request unless the user asks for several, and give back only the YAML.

## The format

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: deployment-unpinned-image # lowercase letters, digits and "-"; unique among the user's checks
spec:
  title: Deployment image without a version # short, names the problem
  severity: warning # critical, warning or info
  remedy: >- # why it matters and what fixes it, for the person reading the finding
    A tag such as latest can point at other code tomorrow. Pin a version tag or a digest.
  resources: [Deployment] # the kinds whose objects are checked: one finding is about one of them
  problem: >- # CEL, true when the object has the problem
    object.spec.template.spec.containers.exists(c, !c.image.contains(":") || c.image.endsWith(":latest"))
  messageExpression: >- # CEL giving the message; or `message:` with plain text; or neither (the title)
    "Unpinned: " + object.spec.template.spec.containers.filter(c, !c.image.contains(":") || c.image.endsWith(":latest")).map(c, c.name).join(", ")
```

The fields of `spec`, and no others:

| Field               | Required       | What it is                                                                                                    |
| ------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| `title`             | yes            | The name of the problem, shown once above its findings.                                                       |
| `severity`          | yes            | `critical` (breaks something now), `warning` (will break, or works badly), `info` (good practice).            |
| `remedy`            | yes            | One or two sentences: why it matters, what fixes it.                                                          |
| `resources`         | yes            | The kinds checked, as `[Deployment, StatefulSet]` or `[{kind: Certificate, apiVersion: cert-manager.io/v1}]`. |
| `related`           | no             | Kinds whose objects the expressions may look at, as `related.<Kind>`.                                         |
| `match`             | no             | CEL, false to leave an object out, such as a system namespace.                                                |
| `problem`           | one of the two | CEL, true when the object has the problem: one finding.                                                       |
| `problems`          | one of the two | CEL giving a list of strings: one finding per string, such as one per container.                              |
| `message`           | no             | Plain text of the finding. Only with `problem`.                                                               |
| `messageExpression` | no             | CEL giving the text of the finding. Only with `problem`; not with `message`.                                  |

Several checks may share a file, separated by `---`, or as the `items` of a `kind: List`.

## What the expressions see

- `object`: the object checked, as the Kubernetes API returns it: `object.metadata`, `object.spec`,
  `object.status`, and `object.data` for a ConfigMap or Secret (Secret values are base64).
- `related`: for each kind in `related`, the list of its objects in the namespace of `object`. For a
  cluster-scoped object, the objects of every namespace. `related.Pod` is `[]` when there are none.
- `now`: the current time, a timestamp.

The language is [CEL](https://github.com/google/cel-spec/blob/master/doc/langdef.md), as in
Kubernetes ValidatingAdmissionPolicy, with:

- the macros `has(x.f)`, `l.exists(e, p)`, `l.all(e, p)`, `l.exists_one(e, p)`, `l.filter(e, p)`,
  `l.map(e, t)`, and `size()`, `in`, `l.join(sep)`;
- strings: `contains`, `startsWith`, `endsWith`, `matches` (RE2), `lowerAscii`, `upperAscii`,
  `split`, `trim`, `size()`;
- `timestamp("2026-01-01T00:00:00Z")`, `duration("15m")`, and arithmetic between them and `now`;
- optional fields: `object.spec.?replicas.orValue(1)`, `object.metadata.?labels["team"].orValue("")`;
- `quantity("500m")` is `0.5`, `quantity("1Gi")` is `1073741824`: a Kubernetes quantity as a number.

## Pitfalls

An expression that fails for an object is reported as an error of the check, not as a finding, so
these mistakes make a check find nothing:

- **A field that may be absent.** The API leaves out empty fields: `labels`, `annotations`,
  `resources`, `limits`, `replicas`, `status` of a new object. Reading one that is absent fails
  ("No such key"). Guard it: `has(object.metadata.labels) && "team" in object.metadata.labels`, or
  read it optionally: `object.metadata.?labels["team"].orValue("") == ""`. `.?` guards only the
  field right after it: `object.status.?phase` still fails on an object without `status`; write
  `object.?status.?phase.orValue("")`. A container's
  `c.resources.limits.memory` needs `has(c.resources.limits) && has(c.resources.limits.memory)`.
- **A field that does not exist.** `.?` and `orValue` turn a misspelled or invented field into its
  default without an error, so the check runs and finds the wrong objects: `lastSuccessfulScheduleTime`
  is always absent, as the field is `lastSuccessfulTime`. Take every field name from a real object or
  from the Kubernetes API reference, never from memory alone.
- **Init containers.** `containers` leaves them out; a pod's are in `spec.initContainers`, which may
  be absent.
- **Pod templates.** A Deployment, StatefulSet, DaemonSet or Job has its pod spec at
  `object.spec.template.spec`; a CronJob at `object.spec.jobTemplate.spec.template.spec`; a Pod at
  `object.spec`.
- **Numbers.** A number from the API compares with any number: `object.spec.replicas > 1` works.
  Arithmetic does not mix it with an integer literal: write `object.spec.replicas * 2.0`, or
  `int(object.spec.replicas) * 2`. `string()` of a number gives its digits, as in
  `"has " + string(size(object.spec.containers)) + " containers"`.
- **Types.** `problem` must be exactly true or false, `problems` a list of strings, and
  `messageExpression` a string. A comparison is a boolean; a field that holds `true` may hold
  something else on another object, so compare: `object.spec.?suspend.orValue(false) == true`.
- **Quotes.** Write CEL strings with double quotes, and put the whole expression in a YAML block
  scalar (`>-`) so that YAML does not read its `:` and `#`.
- **Related objects.** They are of the same namespace only. Look a name up with `exists`:
  `related.Service.exists(s, s.metadata.name == object.spec.serviceName)`.
- **Cost.** An expression runs for every object, every time the cluster changes. Prefer `exists` to
  `filter(...).size() > 0`, and use `match` to leave out what the check is not about.

## Examples

Pods without a readiness probe, one finding per container:

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: pod-without-readiness-probe
spec:
  title: Container without a readiness probe
  severity: info
  remedy: >-
    Without a readiness probe a Service sends traffic to the container as soon as it starts, before
    it can answer. Add a readinessProbe that checks the container can serve.
  resources: [Pod]
  match: >-
    !(object.metadata.namespace in ["kube-system", "kube-public"]) && object.?status.?phase.orValue("") == "Running"
  problems: >-
    object.spec.containers.filter(c, !has(c.readinessProbe)).map(c, "Container " + c.name + " has no readiness probe")
```

Namespaces without a team label:

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: namespace-without-team
spec:
  title: Namespace without a team label
  severity: info
  remedy: Label the namespace with team=<name>, so that alerts and costs reach the team that owns it.
  resources: [Namespace]
  match: '!object.metadata.name.startsWith("kube-")'
  problem: object.metadata.?labels["team"].orValue("") == ""
  message: No team label
```

ConfigMaps that no pod of their namespace uses:

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: unused-configmap
spec:
  title: ConfigMap that no pod uses
  severity: info
  remedy: Nothing mounts or reads it. Delete it if it is left over, or check the name its pods use.
  resources: [ConfigMap]
  related: [Pod]
  match: object.metadata.name != "kube-root-ca.crt"
  problem: >-
    !related.Pod.exists(p,
      p.spec.?volumes.orValue([]).exists(v, v.?configMap.?name.orValue("") == object.metadata.name) ||
      p.spec.containers.exists(c,
        c.?envFrom.orValue([]).exists(e, e.?configMapRef.?name.orValue("") == object.metadata.name) ||
        c.?env.orValue([]).exists(e, e.?valueFrom.?configMapKeyRef.?name.orValue("") == object.metadata.name)))
  message: No pod mounts or reads it
```

Certificates of cert-manager that are not ready, for a custom resource:

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: certificate-not-ready
spec:
  title: Certificate not ready
  severity: warning
  remedy: cert-manager could not issue or renew the certificate. Read the events of the Certificate and of its CertificateRequest.
  resources:
    - kind: Certificate
      apiVersion: cert-manager.io/v1
  problem: >-
    object.?status.?conditions.orValue([]).exists(c, c.type == "Ready" && c.status != "True")
  messageExpression: >-
    object.status.conditions.filter(c, c.type == "Ready").map(c, c.?message.orValue("Not ready"))[0]
```

## Writing one

1. Turn the request into a precise rule: which kinds, which objects to leave out (system
   namespaces, finished pods, objects scaled to zero), and what exactly counts as the problem.
   Prefer a narrow rule with few false findings to a broad one.
2. When you can read the cluster, look at one or two real objects of the kind first, to see which
   fields they have and which ones are absent.
3. Write the check, guarding every field that may be absent.
4. Test it, and fix what the test reports, until it is valid and evaluates without errors:
   - In the Freelens AI chat: `test_check` with the YAML validates it and runs it over the objects
     Freelens has loaded, and reports the problems, the findings it would give and the objects it
     could not evaluate. When it is right, `propose_check` puts it in the Checks page's editor, where
     the user reviews and saves it. Do not ask the user to copy YAML out of the chat.
   - Elsewhere: save it as a `.yaml` file in the user's checks folder, which the Checks page opens
     with "Open folder". The page lists what is wrong with a file next to its name.
5. Say in one or two sentences what the check finds and what it leaves out.

## Sharing a check

- As a file: a check file works on any Freelens. A team can keep its checks in a Git repository
  and clone it into, or link it from, the checks folder.
- In a cluster: "Share in cluster" on the Checks page saves the check as a ConfigMap labelled
  `freelens.app/check: "true"`, with the YAML under the key `checks.yaml`. Everyone who opens the
  cluster in Freelens and may read ConfigMaps runs it. A ConfigMap made another way works the same.
