# Bug reports

This build of Freelens sends bug and crash reports to its own receiver, at
`https://freelens.doud.sh/bug-reports`, where the fork's maintainer reads them.
Nothing is sent without your click, and you see every byte of a report before
you send it.

## Sending a report

Open the composer from any of:

- the **bug icon** at the right of the status bar,
- **Help → Report a bug…**,
- **Report a Bug** on the welcome page,
- **Send a report…** in the notice Freelens shows after a crash.

Describe what happened. An email is optional: give one only if you want a
reply. Below the form is the report exactly as it will be sent, with its size.
Changing the form or the switches rebuilds it. **Send** sends that text and
nothing else, over HTTPS, and shows a reference such as `R-7K3QX2`.

If the report cannot be sent, the composer says why and offers **Copy report**
and **Open the web form**. The web form at the same address works without the
app.

## What a report holds

```json
{
  "schema": 1,
  "kind": "crash",
  "source": "app",
  "description": "The Pods list of a big cluster went white while scrolling.",
  "email": "someone@example.org",
  "app": {
    "version": "2.11.0",
    "electron": "41.2.0",
    "chrome": "146.0.7680.80",
    "node": "24.11.1",
    "os": "linux",
    "osRelease": "6.14.0-37-generic",
    "arch": "x64"
  },
  "features": {
    "aiChatProvider": "claude-code",
    "checkModelClusters": 0,
    "backgroundChecks": true,
    "cloud": ["aws"],
    "rowsService": false,
    "processPerCluster": true,
    "unloadHiddenClusters": true,
    "clusters": 3,
    "freelensServerClusters": 0,
    "extensions": ["@freelensapp/node-pod-menu@1.3.0"]
  },
  "crash": {
    "process": "cluster-frame",
    "reason": "unknown",
    "exitCode": null,
    "at": "2026-12-10T14:03:12.000Z",
    "uptimeSeconds": 5021,
    "count": 1
  },
  "logs": {
    "main": ["info: [CLUSTER]: <cluster-1> connected", "…"],
    "frame": ["…"]
  },
  "redaction": { "secrets": 3, "identifiers": 12, "truncatedLines": 0 }
}
```

- **App:** the version of Freelens, Electron, Chrome and Node, the operating
  system and its release, and the architecture.
- **Features:** which of the fork's features are on, how many clusters there
  are, and the extensions loaded, by name and version.
- **Crash,** when one is attached: which process went, the reason Electron
  gave, when, and how many times within ten minutes.
- **Logs,** with the **Log lines** switch: the last 200 lines of the main
  process's log; for a crashed cluster view also the last lines of that view's
  own log; for a crash of the whole app the end of the previous session's log.
  Also the last few exceptions the main process survived.

A report never holds cluster contents, kubeconfigs, crash dumps, screenshots or
machine identifiers. Electron keeps its crash dumps on this computer, and
Freelens never reads or sends them.

Sizes are capped: the description at 8 KiB, each log line at 500 bytes, the
whole report at 192 KiB. To fit, the oldest log lines are left out and counted
in `truncatedLines`.

## Redaction

Before a report is shown, Freelens takes out of it:

- **Secrets,** everywhere, including what you type: tokens, passwords, keys
  and certificates (PEM blocks, kubeconfig key and certificate fields, AWS and
  Google credentials, JSON Web Tokens, the keys of model providers, GitHub and
  Slack), `Authorization` and bearer headers, passwords in URLs, the values of
  a Secret logged as JSON.
- **Email addresses** in the logs. The address you type, and what you write in
  the description, stay.
- **Names,** with **Hide cluster names and hosts** (on by default): the names,
  ids and contexts of your clusters, your kubeconfig files, API server hosts,
  other host names and IP addresses, your home folder and user name. Each
  becomes a placeholder such as `<cluster-1>` or `<host-2>`, the same one
  throughout the report, so the log still reads. Loopback addresses and the
  names of public software (`k8s.io`, `github.com`, …) stay.

Namespace and object names inside log lines are not taken out. Read the
preview, and turn **Log lines** off if they should not be sent.

## Crashes

Freelens notices when:

- the window's page crashes or runs out of memory,
- a cluster view's process goes,
- the GPU process crashes,
- the whole app ended without quitting: at the next start.

It keeps a short summary of each on this computer and offers, in a notice that
does not block, to send a report. Repeats of the same crash within ten
minutes count as one, so a crash loop asks once. **Not now** closes the notice
for that crash.

Preferences → Application → **Offer to send a report after a crash** turns the
offers off. Help → Report a bug still works.

## Checking for new versions

Freelens tells you of a newer release of this build. It asks GitHub's API for
the fork's releases, without credentials, at most once a day: ten minutes after
it starts, or when you open About and the last answer is older. A stable build
hears of stable releases only; a release candidate also of newer candidates.
Preferences → Application → **Check for new versions** turns this off, and then
Freelens asks nothing.

## The receiver

The receiver is a small service in this repository, under `reports-server/`.
It keeps each report for at most 180 days, stores no IP addresses, and takes a
report only with a proof-of-work over its body and within per-address and
total limits. Its API is documented in `reports-server/README.md`.

To send reports to a receiver of your own while developing, start Freelens
with `FREELENS_BUG_REPORTS_URL` set to its address. Plain HTTP is accepted only
for a receiver on this computer.
