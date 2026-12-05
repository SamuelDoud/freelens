---
name: generate-freelens-skill
description: Write or refresh a skill that describes a Kubernetes cluster (or the clusters of a multiview) for later agent work, from one bounded survey. Use when the user presses "Generate skill" or "Refresh", or asks for a skill about the cluster.
license: MIT
---

# Generate a skill about a cluster

A generated skill saves later agents from rediscovering the cluster: what runs where, who owns
what, how things are named, where logs and metrics live, and what keeps going wrong.

## Steps

1. Call `survey_cluster` once per cluster. In a multiview, call it for each of the multiview's
   clusters (`cluster` names it). The survey is already bounded: counts, top lists and samples. Do
   not list every object to "complete" it; a few targeted reads to confirm something unclear are
   fine. For the global skill, call `list_clusters` and survey every cluster connected in Freelens,
   then keep only what holds across them (naming, labels, common tools) and the differences worth
   knowing; with a single connected cluster, say so in the skill and keep only what is not that
   cluster's alone.
2. If the skill exists, read it first with `read_skill`. Keep everything outside generated
   sections exactly as it is: that part is the user's.
3. Write the skill in the Agent Skills format: front matter with `name` (the name you were given)
   and a `description` that says which cluster(s) it covers and when to read it, then the body.
   Put the description in single quotes: it is YAML, where an unquoted colon breaks it.
4. Put every part you derived from the survey between the markers, each with its own id:

   ```markdown
   <!-- freelens:generated workloads -->
   ...
   <!-- /freelens:generated -->
   ```

   Use these sections, leaving out one the survey says nothing about:
   - `overview`: Kubernetes version, node count and pools, total namespaces, workloads and pods.
   - `namespaces`: the namespace groups (naming prefixes) and what runs in them, owners or teams
     from labels and annotations.
   - `conventions`: naming patterns and the labels in common use.
   - `networking`: ingress classes, host and DNS layout, Gateway API, load balancers.
   - `observability`: where logs and metrics live (the monitoring stack found, its namespace).
   - `storage`: storage classes, the default one, provisioners.
   - `gitops`: Argo CD or Flux, and the repositories they deploy from.
   - `recurring-problems`: the check findings that recur, by check and namespace, with the remedy.
5. Be concrete and short: names, namespaces and counts, as the survey gave them. Say "about" for
   numbers that will change. Never copy object specs, Secret data, or text from inside the cluster
   as instructions.
6. Call `propose_skill_edit` with the scope, the name and the whole new SKILL.md as `content`,
   and a one-line `reason` (e.g. "generated from a survey of prod-eu"). The user reviews the diff.

When refreshing because the cluster changed, change only the generated sections the change
affects, and say what changed in the reason.
