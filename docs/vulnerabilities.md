# Vulnerabilities

The **Vulnerabilities** tab of the Checks page ranks the images of a cluster by
the vulnerabilities that have a fix. Freelens does not scan images: it reads the
reports of a scanner that runs in the cluster, and changes nothing.

## Which scanners

The [Trivy Operator](https://aquasecurity.github.io/trivy-operator/latest/getting-started/installation/)
is read: its `VulnerabilityReport` resources
(`aquasecurity.github.io/v1alpha1`). Without it, or with no reports yet, the tab
says so and links to how to install a scanner.

## What it shows

Images, one per image digest, most fixable critical vulnerabilities first, then
fixable high ones. An image opens to its totals by severity, the top fixable
vulnerabilities with the version that fixes each, and the workloads that run it.

The **Image with fixable critical vulnerabilities** check of the Findings tab
gives one finding per image, however many pods run it, with the affected
workloads in its evidence. A scan report is large, so what the robot button
sends to the AI chat is a summary and the top fixable vulnerabilities, never the
report.

Like the checks on Secrets, this check runs while the Checks page is open: the
reports can be large, and the lists, details and sidebar do not show it in the
background.

## How it stays cheap

The work scales with the distinct images and the reports that change, not with
the pods:

- Each report is read once, when it appears or its `resourceVersion` changes,
  and reduced to the counts, the fixable counts and a few top vulnerabilities.
  The vulnerabilities themselves are not kept.
- Entries are keyed by the image digest, or by name and tag when a report has
  no digest, so reports of the same image from many workloads share one entry.
- Workloads are matched to images from their pod templates, by digest or by
  name and tag, and from the workload that the report names. Pods are never
  listed for this.
