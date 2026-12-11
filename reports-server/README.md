# Freelens bug report receiver

Receives the bug and crash reports that Freelens sends when its user clicks
**Send** (see [docs/bug-reports.md](../docs/bug-reports.md)), keeps them for a
while, and shows them on admin pages behind a password. One Go binary, standard
library only.

## API

Everything is served under a base path, `/bug-reports` by default.

| Method and path             | What it does                                                      |
| --------------------------- | ----------------------------------------------------------------- |
| `GET /`                     | The report form, for people without the app                       |
| `GET /api/challenge`        | A proof-of-work challenge: `{challenge, difficulty, expiresAt}`   |
| `POST /api`                 | A report, as JSON, with the solved challenge; `201 {"id": "R-…"}` |
| `GET /healthz`              | `ok`                                                              |
| `GET /admin`                | The reports, newest first; `?kind=bug\|crash&version=…&page=…`    |
| `GET /admin/r/<id>`         | One report; `/admin/r/<id>.json` downloads it                     |
| `POST /admin/r/<id>/delete` | Deletes it (same-origin only)                                     |

A report is posted with the headers `X-Freelens-Challenge` (from
`/api/challenge`) and `X-Freelens-Nonce`, a decimal number for which

```text
sha256(challenge ":" nonce ":" hex(sha256(body)))
```

starts with `difficulty` zero bits. The work is bound to the body, a challenge
is accepted once and expires after ten minutes. The receiver answers `400` with
`"code": "challenge-expired"` for an expired one: ask for another.

The body's shape is in `internal/report/report.go`; unknown fields are dropped,
known ones must have their type and size. Refusals are JSON
`{"error", "code"}`: `413` over 256 KiB, `415` not JSON, `429` over a limit
(with `Retry-After`), `503` when the day's total is reached.

## Limits and storage

- Per client address: 30 challenges an hour, 10 reports an hour and 30 a day.
  The address is hashed with a salt made at start, kept in memory only, in a
  table of at most 10,000 entries; it is never written to disk.
- In total: 200 reports a day and 3,000 challenges an hour, which bound what a
  client that forges its address can do.
- Each report is a JSON file, `<data>/reports/<yyyy>/<mm>/<id>.json`, written
  atomically. The oldest go when a report is older than the retention (180
  days) or the store holds more than 2,000 reports or 512 MiB.

Behind Cloudflare and ingress-nginx, run with `-trust-proxy-headers` so that the
client address comes from `CF-Connecting-IP` (or `X-Real-IP`).

## Configuration

Flags (`freelens-reports -h`): `-listen` (`:8080`), `-metrics-listen` (`:9090`,
Prometheus text at `/metrics`), `-data` (`/data`), `-base-path`,
`-difficulty` (18), `-trust-proxy-headers`, `-retention`, `-max-reports`,
`-max-bytes`, `-reports-per-hour`, `-reports-per-day`,
`-reports-per-day-in-total`.

The admin pages use HTTP basic auth against `ADMIN_USER` (default `admin`) and
`ADMIN_PASSWORD` from the environment; without a password they are off. Ten
failed sign-ins a minute from one address lock it out for the rest of the
minute. Report content is untrusted: every page escapes it and is served with
a strict Content-Security-Policy and no inline script.

## Build and deploy

```sh
go test ./...
docker build -t freelens-reports:dev reports-server
```

Without Docker, build the binary with `CGO_ENABLED=0 go build ./cmd/freelens-reports`
and append it to `gcr.io/distroless/static-debian12:nonroot` with `crane append`.

`deploy/` is a kustomize base: a Deployment of one replica (the store is a
directory), its Service, a 1 Gi PersistentVolumeClaim and a ServiceMonitor. An
overlay adds the namespace, the image, the Secret `freelens-reports-admin`
(`username`, `password`) and an Ingress for the path `/bug-reports`.
