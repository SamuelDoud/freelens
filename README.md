# Freelens, performance fork

<picture>
  <img alt="Freelens logo" src="docs/images/logo.svg" width="110" align="left">
</picture>

A desktop application for Kubernetes clusters, for macOS, Windows and Linux.
It is a fork of [Freelens](https://github.com/freelensapp/freelens) 2.0.0,
which is itself the continuation of Open Lens. It is **not made, reviewed or
supported by the Freelens team**: report problems with this build here, not
upstream.

The fork is about three things: staying fast and light on large clusters;
finding problems in a cluster and changing it with care, with checks, dry
runs, locks and a record of every change; and a set of features that upstream
does not have. It keeps upstream's extension API, so extensions written for
Freelens 2.0 run unchanged.

<br clear="left">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/fork-hero-dark.jpg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/fork-hero-light.jpg">
  <img
    alt="The Pods list of a demo cluster with the details of one pod open under its row: a finding that its container ran out of memory, and a memory chart with the usage, the request and the limit"
    src="docs/images/fork-hero-light.jpg"
  >
</picture>

The screenshots show a demo cluster with synthetic metrics.

## How it differs from Freelens

The [release notes](https://github.com/SamuelDoud/freelens/releases) measure
each release against upstream on the same machine and clusters, losses
included.

### Checks

Freelens finds problems in a cluster's objects and shows them where you look.
A check is a rule over the objects of one or more kinds: a container that
cannot start or ran out of memory, a pod that cannot be scheduled, a Service
that selects no pod, an Ingress that sends to a Service that does not exist, a
certificate that expires. Checks only read: running them changes nothing in
the cluster.

- **Where findings show:** a **Checks** page below Cluster in the sidebar, the
  number of critical and warning findings next to it, a mark on the edge of
  list rows and a count in the list header, the top of an object's details,
  and a column in the catalog. The info mark next to a check says why it
  matters and what usually fixes it.
- **Clearing:** a finding that is known or dealt with can be cleared, one at a
  time, by check, or from an object's details. It shows again only when it
  changes.
- **Your own checks:** a check is a short YAML rule in CEL, the expression
  language of Kubernetes admission policies, with an editor that tests it
  against the cluster as you type. Checks live in a folder that a team can
  keep in Git, or in a ConfigMap in the cluster that everyone who opens it
  runs.
- **With AI:** the AI chat writes a check from a description and explains a
  finding and how to fix it.

- **Before an upgrade:** the **Upgrade preflight** tab of the Checks page
  takes the version you plan to upgrade to and shows what would break: objects
  and Helm releases that use API versions that version removes, kubelets too
  far behind, webhooks and budgets that block a drain, and the add-ons to
  verify. See [docs/upgrade-preflight.md](docs/upgrade-preflight.md).
- **Vulnerabilities:** the **Vulnerabilities** tab ranks the images of the
  cluster by the vulnerabilities that have a fix, from the reports of a scanner
  running in the cluster, read once per image digest however many pods run it.
  See [docs/vulnerabilities.md](docs/vulnerabilities.md).
- **Policy reports:** the audit-mode violations that Kyverno, or any engine
  that writes PolicyReports, reports for the objects of the cluster show as
  findings in the lists, the details and the sidebar count, with the policy,
  the rule and the message. See [docs/checks.md](docs/checks.md#policy-reports).

See [docs/checks.md](docs/checks.md).

### Changes

Every change Freelens makes to a cluster, from its views, editor, create dock,
Helm views and AI chat, goes the same way:

- **A lock check:** if someone else holds a lock on the object, Freelens says
  who and why, and asks before going ahead.
- **A dry run first:** the change is tried with `dryRun=All`, so the cluster's
  admission policies and webhooks (ValidatingAdmissionPolicy, Kyverno,
  Gatekeeper) say yes or no before you confirm. The confirmation shows the
  verdict and the diff, and a denied change cannot be confirmed. An AI agent
  gets the denial back and can adjust.
- **No lost updates:** a change carries the version of the object you saw. If
  the object changed since, Freelens shows what changed and asks again instead
  of overwriting it.
- **A record:** who made the change (your Kubernetes identity as the API
  server sees it), how (in the UI, or by which AI agent and model, and who
  approved it), what, the dry run's verdict and the outcome, with a diff in
  which the values of Secrets are redacted. The records are on your computer,
  on the **Changes** page below Checks, filtered by who, kind, namespace and
  outcome, and exported as JSON lines or OpenTelemetry. In the cluster, every
  change also shows as an Event on its object, and an administrator can
  install a `ChangeRecord` resource that keeps the records there for the
  team, readable with the built-in `view` role.
- **Locks:** **Lock** on an object, a workload with everything it owns, or a
  whole namespace, with a reason and a time limit. A lock is a Kubernetes
  Lease, so it ends on its own. It binds Freelens users; the documentation
  has a Kyverno policy that enforces it for every client.
- **Nodes:** cordon, uncordon and drain act through the API. A drain evicts
  pods through the Eviction API and stops, naming the pod, when a
  PodDisruptionBudget refuses.

Commands typed in the terminal and anything done with other tools are not
recorded. See [docs/change-records.md](docs/change-records.md).

### Timeline

The details of a workload, a pod or a namespace have a **Timeline** of what
changed and what went wrong around it, newest first: rollouts with what
changed in the pod template (images, env, resources), scaling, Helm revisions,
Freelens change records, writes to the ConfigMaps and Secrets it uses, OOM
kills and restarts, Warning events and node trouble. A line above the list
names the first problem and the change that came just before it. It works from
what the cluster keeps, and merges the in-cluster Freelens server's history
when the cluster uses it. **What changed before this** on a check finding
opens it at the finding's time, and the AI chat reads it with its
`recent_changes` tool. See [docs/timeline.md](docs/timeline.md).

### Control plane

**Control plane**, right below Cluster in the sidebar, shows the health of the
API server, flow control, storage, the scheduler, the controller manager and
the admission webhooks, from the Kubernetes API alone: no agent, no
Prometheus. Its badge names the platform it detected (EKS, GKE, AKS or
Kubernetes) and a dot its health; the top of the cluster overview has the same
in one line. Every chart that has no data says why and how to fix it, such as
the RBAC rule to grant. It samples only while the page is shown, parses
`/metrics` off the main thread and watches nothing; closed, it costs one
`GET /readyz` every five minutes. The AI chat reads it with its
`control_plane_health` tool. See [docs/control-plane.md](docs/control-plane.md),
and [docs/cloud-providers.md](docs/cloud-providers.md) for adding a platform.

### GPUs

On a cluster with GPU nodes, **GPUs** below Nodes shows each GPU's use,
memory, heat, power and errors, the pods that hold GPUs and leave them idle,
and the pods waiting for GPUs, from the cluster's Prometheus or straight from
NVIDIA's DCGM exporters. Checks find idle GPUs, XID and memory errors,
throttling, unhealthy devices and GPU nodes without an exporter, and the AI
chat reads it all with its `gpu_health` tool. GPU nodes and pods get a GPU
section in their details; nothing else changes, and a cluster without GPUs
sees none of it. See [docs/gpus.md](docs/gpus.md).

### Cloud integration

On EKS and GKE, Freelens reads the cloud with the credentials the kubeconfig
already uses (your `credential_process`, SSO, gcloud): the Control plane
page's history from CloudWatch or Cloud Monitoring, posture checks of the
cluster's cloud configuration on the Checks page, and the platform's upgrade
insights in Upgrade preflight. It proves the cloud's cluster is the
kubeconfig's before reading anything, only reads, stores no credential, and
meters every billed read against a monthly limit that scales with your
clusters. Preferences → Cloud lists every call it may make, with a live log,
and turns it off. See [docs/cloud-integration.md](docs/cloud-integration.md).

### Freelens server (optional)

A cluster admin can install the Freelens server in the cluster with its Helm
chart. A Freelens app that connects to such a cluster offers to use it; when
you turn it on for that cluster, the app, its terminals and the AI CLIs reach
the cluster through the server, still signed in as you. The server shares one
Pods list for everyone and keeps a longer history of what changed. It scales
out with the number of users, and when it stops answering, Freelens connects
directly again by itself. Without the server, or with it off, nothing changes.
See [docs/server.md](docs/server.md).

### Performance

- **Lists load progressively and stay loaded.** A list streams in pages while
  its watch is already running, and going back to a list you have seen does
  not load it again.
- **A Pods list served by a helper.** An optional helper process per cluster,
  written in Go, keeps the Pods list as compact rows and streams the changes,
  so the list and the Workloads overview do not load every full pod. Turn it
  on in Preferences → App → Experimental; it is off by default, and steps
  aside by itself when it cannot serve a cluster.
- **Fast without admin rights.** Each kind you may list across the cluster is
  listed and watched with one request, as for an admin; only the kinds you may
  see just namespace by namespace load that way, with a bounded number of
  watches. Each cluster has its own connection to the window, so one cluster
  cannot hold up another. See [Cluster permissions](docs/cluster-permissions.md).
- **Fewer requests to the cluster.** Permissions and API discovery are checked
  once per connection and cached on disk between runs, a cluster or a chart
  that is not on screen stops polling, and metric charts ask only for the
  points they do not have yet.
- **Less work in the window.** Sorting, filtering, searching and watch updates
  do work in proportion to what changed, not to the size of the list, and
  components render once per change instead of twice.
- **Less memory.** Kubernetes objects are lighter, events are capped per object
  and overall, and a cluster left hidden for a while unloads its view and
  restores it when you come back (Preferences → App).
- **A faster start.** The editor, the Kubernetes client and other large
  libraries load when first used, and the interface's scripts are cached
  between launches.
- **Helm releases come from the cluster,** read from the release Secrets the
  window already watches, instead of running `helm ls` on every refresh.

### Features

- **AI chat** in a dock tab, a side panel or its own window. It drives Claude
  Code, Codex or Muse as installed on your computer, or any OpenAI-compatible
  server, also on another host over SSH. It answers with Freelens's own tools
  (lists, logs, events, metrics) and changes nothing unless you tick "Allow
  changes" and approve each change. Text from the cluster reaches the model
  marked as data, Secret values never reach it, and **Stop all agents** in the
  top bar stops every running agent at once. See [docs/ai-chat.md](docs/ai-chat.md).
- **One connection per cluster and user.** Opening a cluster that is already
  open under another catalog entry, as the same user, does not open a second
  connection: Freelens names the open entry and offers **Switch to** it, or
  **Disconnect** it **and connect this one** in one click. A multiview connects
  only one of two such entries and asks which. The same cluster as another
  user, such as an admin and a viewer, connects as usual. A cluster is told apart by the UID of its
  `kube-system` namespace and a user by the API server's own answer to who they
  are, so two kubeconfig entries for the same cluster and credentials match
  whatever their names.
- **AI check model** (Checks page): a model you choose reads the cluster's
  findings and Warning Events grouped into themes, so that thousands of
  events cost no more than a few themes, and writes a digest of the cluster
  and a suggested fix per theme. A fix is made only when you approve it,
  after its dry run and diff, through the change pipeline. **Suggest checks**
  proposes new checks for the cluster, tested before you keep them. Off until
  you turn it on for a cluster. See [AI check model](docs/check-model.md).
- **AI spending limits** in Preferences → AI spending, one setting for every
  cluster. Freelens lists the model sources it can use and sorts each into pay
  per use (an API key), subscription (a CLI signed in to a plan) or local; you
  can change the kind. Pay per use is limited in dollars a month, a
  subscription to a percentage of each usage window of its plan, a local model
  in tokens an hour. Background AI work stops first, at its own limit, and does
  not start a run that would go past it; chats are warned at 80% and stop at
  100% until you let them go on. By default background work may spend $10 a
  month on pay per use and 20% of a subscription, local models are unlimited,
  and chats are metered but not limited. Every run is written to a local usage
  ledger you can export. See [AI spending](docs/ai-spending.md).
- **Skills for the agents:** your own guides (cluster layout, conventions,
  runbooks) as plain folders in the Agent Skills format, for every cluster, a
  multiview or one cluster. Agents read one when it helps and propose edits you
  review as a diff; "Generate skill" writes one from a survey of the cluster.
  **Use my skills** also gives the chats the skills you keep for Claude Code
  or Codex, read-only and without running their scripts.
  See [Skills](docs/skills.md).
- **Details under the row.** A row opens its details in place, several at a
  time, while the list holds its order. The side drawer is one click away, or
  the default again in Preferences → App.
- **Advanced search** by any column, with conditions as chips (age,
  quantities, restarts, the kind of controller, …), and saved searches.
- **Multiviews:** several clusters in one view. **Combined**, the default,
  lists the pods, workloads, nodes, namespaces, events and check findings of
  all of them together, with a Cluster column and a Cluster filter that works
  like the namespace filter; an object's details and actions open in its own
  cluster. Side by side, stacked and grid show each cluster's own view. Create
  one with **New multiview** in the Catalog or the **+** of the cluster bar, or
  **Add to multiview** on a cluster's menu. See [docs/multiview.md](docs/multiview.md).
- **Back and forward** through what you looked at, including inside a page.
- **Definitions:** hold Option (macOS) or Alt and hover a menu item, a tab or
  a list title to see what that kind of resource is.
- **More kinds of resources,** including the newer workload, network, storage,
  access-control and device APIs, when the cluster serves them.
- **Pod charts as lines,** with the requests and limits drawn in, and the
  minimum, median, 90th percentile and maximum of each series; columns and
  search for requests and limits.
- **Appearance:** themes as files, which you can import and export, window and
  menu transparency, the interface font, and per-cluster icon colours.
- **Remote host (trial):** a cluster setting that runs the cluster's
  Kubernetes proxy on another computer over SSH, so the cluster is reached
  with that computer's network and credentials. The proxy binary has to be
  placed on that computer by hand.
- **Bug reports:** the bug icon in the status bar, or Help → Report a bug,
  sends a report of this build straight from the app; after a crash Freelens
  offers to. You see the whole report, redacted, before it is sent, and
  nothing is sent without your click. See [docs/bug-reports.md](docs/bug-reports.md).

### Compatibility

- **Extensions:** the extension API is upstream's, so extensions for
  Freelens 2.0 work as they are.
- **Settings:** the fork installs as "Freelens" with the same application id
  and settings folder as upstream. Installing it replaces an upstream
  installation, and the two share clusters, preferences and extensions.
  Upstream ignores the settings the fork adds; back up the settings folder
  before switching between the two.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/fork-checks-dark.jpg">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/fork-checks-light.jpg">
        <img
          alt="The Checks page, with findings grouped by check and sorted by severity"
          src="docs/images/fork-checks-light.jpg"
        >
      </picture>
      <br>The Checks page.
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/fork-changes-dark.jpg">
        <source media="(prefers-color-scheme: light)" srcset="docs/images/fork-changes-light.jpg">
        <img alt="The Changes page, with a change record open and its diff" src="docs/images/fork-changes-light.jpg">
      </picture>
      <br>The Changes page, with a record and its diff open.
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <div align="center">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/images/fork-dry-dark.jpg">
          <source media="(prefers-color-scheme: light)" srcset="docs/images/fork-dry-light.jpg">
          <img
            alt="The confirmation of a restart, with the verdict of the dry run and the diff"
            src="docs/images/fork-dry-light.jpg"
            width="640"
          >
        </picture>
      </div>
      <br>The confirmation of a change, with the dry run's verdict and the diff.
    </td>
  </tr>
</table>

## Requirements

Kubernetes 1.22 or later. Older clusters fall back to the bundled `kubectl`,
which may not work correctly; a different one can be set in Preferences.

## Downloads

Download from the
[releases](https://github.com/SamuelDoud/freelens/releases) page. The
packages of upstream Freelens (Homebrew, WinGet, Scoop, Flathub, Snap, APT,
AUR) install upstream, not this fork.

### macOS

Apple silicon (arm64), as a DMG or a ZIP, for macOS 13 or later.

The application is signed ad hoc and not notarized, so Gatekeeper reports it
as from an unidentified developer. To open it the first time, use System
Settings → Privacy & Security → "Open Anyway", or remove the quarantine flag
after copying it to Applications:

```sh
xattr -dr com.apple.quarantine /Applications/Freelens.app
```

### Linux

An AppImage for x86_64, for Linux with GNU C Library 2.34 or later (Debian 12,
Fedora 35, Ubuntu 22.04 and later, or a rolling release distribution).

The AppImage needs libfuse 2 and zlib:

```sh
sudo apt install libfuse2 zlib1g-dev
```

Run it with:

```sh
./Freelens*.AppImage --no-sandbox --ozone-platform-hint=auto --enable-features=WebRTCPipeWireCapturer --enable-features=WaylandWindowDecorations --disable-gpu-compositing
```

#### Secret store

Extensions keep tokens and passwords encrypted with the desktop's secret
store: GNOME Keyring or another Secret Service provider through libsecret, or
KWallet. The application finds it on its own on GNOME, KDE, Cinnamon, XFCE
and other common desktops. On a desktop it does not recognise, such as sway,
Hyprland or i3, the extensions cannot keep such values, so name the secret
store when you start the application:

```sh
./Freelens*.AppImage --password-store=gnome-libsecret
```

Use `gnome-libsecret` for any Secret Service provider, such as GNOME Keyring
or KeePassXC, and `kwallet5` or `kwallet6` for KWallet. The provider must be
running in the session.

### Windows

x64, for Windows 10 or later: an installer (`Freelens-Setup-*.exe`) or a
portable executable that runs without installing (`Freelens-*-portable.exe`).

The executables are not code-signed, so SmartScreen warns the first time:
choose "More info", then "Run anyway".

#### WSL

The terminal can run a WSL shell: set the shell to `wsl.exe` in the terminal
preferences. The `kubectl` and `helm` commands of the WSL distribution then
use the cluster opened in Freelens.

WSL 2 requires the mirrored networking mode. Add it to the
`%UserProfile%\.wslconfig` file:

```ini
[wsl2]
networkingMode=mirrored
```

Then restart WSL with `wsl --shutdown`.

## Development

[DEVELOPMENT.md](DEVELOPMENT.md) describes how to build the application from
source, and [AGENTS.md](AGENTS.md) the architecture and the rules of the code
base.

## Extensions

Extensions are written against the extension API of Freelens 2.0, documented
in [`docs/extensions`](docs/extensions). Upstream's
[extensions discussion](https://github.com/freelensapp/freelens/discussions/2291)
lists the published ones.

The skills for coding agents that create Freelens extensions and port v1
extensions to the v2 extension API are the `freelens` plugin of
[Claude Code](https://code.claude.com/docs/en/plugins), whose `SKILL.md` files
in [`plugins/freelens/skills`](plugins/freelens/skills) other agents read too.
Add the marketplace with `--sparse`, which checks out only the plugin instead
of the whole Freelens repository, then install the plugin from it:

```sh
claude plugin marketplace add freelensapp/freelens --sparse .claude-plugin plugins
claude plugin install freelens@freelens
```

`/freelens:create-extension` starts a new extension from a copy of
[freelens-example-extension](https://github.com/freelensapp/freelens-example-extension),
and `/freelens:port-extension-to-v2` ports an extension written for the v1
extension API.

### Marketplace

Freelens has an in-app extension Marketplace: the Marketplace tab of
Preferences sets the index, and the Extensions page lists and installs from it.
The index is upstream's
[freelens-marketplace](https://github.com/freelensapp/freelens-marketplace),
signed so that Freelens checks it before it installs anything, and it works the
same in this fork. An extension installs at the newest version that matches the
running application. Extensions can also be installed by npm package name, from
a tarball, or from a directory; one that is not verified stays disabled until
you enable it.

Extensions that complement the fork, for what Freelens does not show itself:

- Flux, External Secrets, cert-manager, Velero, CloudNativePG, KEDA, Karpenter
  and the other operator and CRD views
- GPU usage per pod and device
- Resource Map, a graph of resources and how they relate

Extensions that overlap built-in features, and are better left out:

- The AI assistant extensions (AI, Freelens for Claude and AgentBridge) run a
  second chat beside the fork's. Their agents bypass the fork's safeguards,
  [change records](docs/change-records.md) and spend limits.
- Certificate Info, Node Pod Menu, Multi Pod Logs and the old Aqua Trivy
  extension do what the application already does, with secret certificate
  details and checks, node and pod menus, multiview logs and the vulnerability
  triage.

What an extension changes in a cluster is not recorded in the change records.

## Upstream

[Freelens](https://freelens.app) is developed by the Freelens team and its
community: the [repository](https://github.com/freelensapp/freelens), the
[discussions](https://github.com/freelensapp/freelens/discussions) and
[Discord](https://discord.gg/NjKZERK95Y). This fork depends on their work;
support them if you use it.

## License

This repository is a fork of [Freelens](https://github.com/freelensapp/freelens),
itself a fork of [Open Lens](https://github.com/lensapp/lens/tree/master), the
core of [Lens Desktop](https://k8slens.dev), with the aim of carrying forward
its open-source version.

Copyright (c) 2024-2026 Freelens Authors.

Copyright (c) 2022 OpenLens Authors.

[MIT License](https://opensource.org/licenses/MIT)
