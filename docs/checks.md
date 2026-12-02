# Checks

The Checks page of a cluster lists the problems that Freelens finds in the
cluster's objects. A check is a rule over the objects of one or more kinds: a
container that cannot start, a Service whose selector matches no pod, a Secret
whose certificate expires, an Ingress that sends to a Service that does not
exist. Checks only read: running them changes nothing in the cluster.

## Where findings show

- On the **Checks** page, below **Cluster** in the sidebar, grouped by check,
  most severe first. Each group says why the problem matters and what usually
  fixes it, and each finding opens the object's details when clicked.
- Next to **Checks** in the sidebar, as the number of critical and warning
  findings.
- In the lists: a row whose object has a critical or warning finding is marked
  on its left edge, and the header of the list says how many of the objects it
  shows have one.
- At the top of an object's details.
- In the catalog, in the **Checks** column of each cluster opened since
  Freelens started.

Everywhere but the Checks page, findings show only while the checks run in
the background, which the switch at the top of the page turns off. In the
background, the checks do not load ConfigMaps or Secrets, which can be many
and large: the checks that read them run only while the page is open.

A check that is noisy for a cluster can be turned off from its group, and
turned on again from the **Turned off** list at the end of the page.

## Writing a check

A check of your own is a YAML document with CEL expressions, the language of
Kubernetes ValidatingAdmissionPolicy:

```yaml
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: namespace-without-team
spec:
  title: Namespace without a team label
  severity: warning
  remedy: Label the namespace with team=<name>, so that alerts reach its owner.
  resources: [Namespace]
  match: '!object.metadata.name.startsWith("kube-")'
  problem: object.metadata.?labels["team"].orValue("") == ""
  message: No team label
```

The format, the variables the expressions see and the usual mistakes are in
the [`write-freelens-check`](../plugins/freelens/skills/write-freelens-check/SKILL.md)
skill, which is written for people and AI agents alike.

**New check** on the Checks page opens an editor that tests the check while
you type: it says what is wrong with it, or which objects it finds and which
it could not evaluate.

**Write a check with AI** asks the AI chat for one. The chat reads the guide,
looks at objects of the cluster, tests its check until it is valid, and puts
it in the editor, where you review it before saving. On a finding, the robot
button asks the chat to explain the finding and how to fix it.

## Sharing checks

- **Your checks** are YAML files in the checks folder of your Freelens user
  data, which **Open folder** opens. They run for every cluster. A file may
  hold several checks, separated by `---`. A team can keep its checks in a Git
  repository and clone it into the folder.
- **Shared in a cluster**: **Share in cluster** in the editor saves the check
  as a ConfigMap labelled `freelens.app/check: "true"`, with the YAML under
  the key `checks.yaml`. Everyone who opens the cluster in Freelens and may
  read ConfigMaps runs it. A ConfigMap made another way, by GitOps say, works
  the same.

The page lists every file and shared ConfigMap, and what is wrong with the
ones that are not valid.
