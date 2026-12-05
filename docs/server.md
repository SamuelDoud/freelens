# Freelens server

The Freelens server is an optional service that runs in a cluster. A Freelens
app that connects to the cluster can reach it through the server instead of
going to the Kubernetes API server directly. It then gets:

- **shared Pods rows:** the server keeps one cache of the cluster's pods for
  everyone, so the Pods list and the Workloads overview of every user load
  from it instead of each app watching every pod. The list built from rows
  shows CPU and memory usage (from metrics-server, a dash until a pod has
  any) and the check findings of its pods, but not the warning, ports, IP and
  logs columns, which need the full pod or its events;
- **a longer timeline:** the server records what changed in the cluster
  (rollouts, scales, configuration, Helm revisions, restarts, node problems,
  warnings, Freelens change records) and keeps it longer than the cluster
  keeps its Events and history;
- **one place for many users,** which scales out with the number of users.

Nothing changes for a cluster without the server, nor for a user who does not
turn it on: Freelens then talks to the API server as it always has.

## Using it

When Freelens connects to a cluster, it reads one ConfigMap,
`kube-public/freelens-server`, which the server's Helm chart creates and every
signed-in user may read, and reads it again regularly while the cluster is
connected. When it is there, Freelens tells you once that the cluster has a
Freelens server, with a button to use it. Freelens does not check the version
in the marker.

The choice is per cluster and per computer, and is off until you turn it on:
**Cluster Settings → Freelens server → Use the Freelens server**. The same
section shows the server's address and whether the cluster is connected
through it.

When it is on, everything the app sends to the cluster goes through the
server: the views, the terminals with their `kubectl` and `helm`, and the AI
CLIs, which use the cluster's proxy kubeconfig. Each request still carries
your own credentials.

Each connection to the cluster starts on the API server; once the cluster
answers, Freelens checks that the server answers too and moves to it. While
on the server, Freelens asks it regularly whether it still answers, and at
once when a request to the cluster fails. When it stops answering, Freelens
goes back to the API server by itself and says so. It reads the marker again
at every new try, and tries the server again after a minute, then after two,
four and so on up to ten minutes while it keeps failing. It returns to the
server only after the server has answered several times in a row, so a server
that comes and goes does not move the cluster back and forth.

The marker is followed while the cluster uses the server: a new address or CA
certificate in it moves the cluster to the new server after a check, and a
marker that is gone at two reads in a row, within about two minutes, sends the
cluster back to the API server.

Moving between the server and the API server restarts the cluster's proxy,
which ends every request in flight. Commands running in the cluster's
terminals, such as `kubectl -w`, and its port forwards, end with the switch,
and Freelens says so when it falls back.

The server is not used for a cluster reached through a remote host, nor for a
kubeconfig that signs in with a client certificate when the server does not
accept client certificates (see below). The settings say so when it applies.

## Who you are on the server

The server never lets you see or do more than your own RBAC allows, and the
API server sees every request as yours, in its decisions and in its audit log.

- **Tokens** (OIDC, EKS, GKE, ServiceAccount tokens, and the tokens of
  credential plugins) go through the server unchanged. The API server checks
  them as if you had sent them directly.
- **Client certificates,** such as the admin kubeconfig of a kubeadm
  cluster, cannot go through a proxy: the TLS connection ends at the server.
  With the client certificate mode on, the server checks your certificate
  against the cluster's client CA and makes your request **as your user**
  (the certificate's common name) **and groups** (its organizations), through
  Kubernetes impersonation. A request made with a client certificate may not
  ask to impersonate someone else.

For its own endpoints, the shared rows and the timeline, the server asks the
API server who you are (a TokenReview, or your verified certificate) and what
you may see (SubjectAccessReviews), and keeps the answers for a short time.
You see the rows of the namespaces where you may list pods, also those that
have no pods yet, whose first pod then arrives on the open stream, and the
timeline entries of the objects you may list. A user who may list pods nowhere
gets no shared rows, and the app uses its own lists. The server knows the
namespaces from its own list of them; where it may not list them, it uses the
namespaces that have pods.

### The client certificate mode

The mode is off by default, because it gives the server's ServiceAccount the
right to impersonate users and groups. Without a limit, that includes
`system:masters`, so anyone who can take over the server's pods could act as
any user of the cluster. Turn it on only when you need it, and limit whom the
server may impersonate with `gateway.clientCertificates.impersonation.users`
and `.groups`, for example to the admin user and group of a kubeadm cluster.

The server checks certificates against the CA of its ServiceAccount, which is
the cluster's CA. When the cluster signs client certificates with another CA,
give that CA to the chart (`gateway.clientCertificates.clientCA`).

The mode needs the TLS connection to reach the server's pods unbroken: a
Service of type LoadBalancer, or an Ingress with TLS passthrough. An Ingress
that ends TLS itself drops the certificate; tokens still work through it when
it connects to the server over HTTPS.

Signing in with OIDC at the server itself, for clusters whose API server does
not know the OIDC provider, is not available.

## Installing

The chart is in [`charts/freelens-server`](../charts/freelens-server). The
server needs one address that the users' computers reach, which goes in the
marker as `discovery.url`. With a load balancer:

```sh
helm install freelens-server charts/freelens-server \
  --namespace freelens-server --create-namespace \
  --set discovery.url=https://203.0.113.10 \
  --set gateway.service.type=LoadBalancer \
  --set gateway.service.loadBalancerIP=203.0.113.10
```

The chart installs:

- the **gateway**, a Deployment of stateless replicas with a
  HorizontalPodAutoscaler and a PodDisruptionBudget, behind a Service, and
  optionally an Ingress;
- the **recorder**, a StatefulSet with a volume, which holds a Lease so that
  only one replica records;
- the RBAC of both, the **marker** ConfigMap in `kube-public` with a Role
  that lets every signed-in user read it, and a TLS certificate;
- optionally a ServiceMonitor and NetworkPolicies.

Upgrading is `helm upgrade` with the same values. Removing the release removes
the marker too, and the apps go back to the API server at their next
connection.

### The image

The image, `ghcr.io/samueldoud/freelens-server`, is a private package: the
cluster pulls it with a Secret holding a GitHub token that may read packages
(`read:packages`):

```sh
kubectl create namespace freelens-server
kubectl -n freelens-server create secret docker-registry ghcr \
  --docker-server=ghcr.io --docker-username=<GitHub user> \
  --docker-password=<token with read:packages>
helm install freelens-server charts/freelens-server --namespace freelens-server \
  --set 'imagePullSecrets[0].name=ghcr' …
```

To keep the token out of the cluster, copy the image into a registry the
cluster already pulls from and set `image.repository` to it. The image can
also be built from [`server/Dockerfile`](../server/Dockerfile), with the
repository's root as the context.

### Certificates

The gateway serves HTTPS. By default the chart makes a CA and a certificate
for the Service's names and the host of `discovery.url`, keeps them across
upgrades, and puts the CA in the marker, so that the apps trust the server
without anything installed on the computers. Alternatives:

- `tls.secretName`: a `kubernetes.io/tls` Secret you provide. Its `ca.crt`
  goes in the marker, or set `discovery.caBundle`.
- `tls.certManager.enabled` with an issuer: cert-manager issues and renews
  the certificate. Set `discovery.caBundle` unless the issuer is publicly
  trusted.

To rotate the CA, publish the new CA in the marker first, or both the old and
the new in one bundle, and move the server's certificate to the new CA after
the apps have read the marker. The apps follow a new CA in the marker without
reconnecting; a server whose certificate changes before the marker does is
not trusted until they have.

### Values

The chart's [`values.yaml`](../charts/freelens-server/values.yaml) describes
every value. The ones most installations set:

| Value                                                           | What it does                                                                                   |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `discovery.url`                                                 | The HTTPS address the apps connect to. Required.                                               |
| `gateway.service.type`                                          | `ClusterIP` (default), or `LoadBalancer` to reach the server from outside the cluster.         |
| `gateway.ingress.*`                                             | An Ingress for the gateway instead of a load balancer.                                         |
| `gateway.maxConnectionAge`                                      | How long a client keeps a connection before it is asked to open a new one (default `30m`).     |
| `gateway.shutdownDelay`, `gateway.shutdownTimeout`              | How long a stopping replica reports not ready, then waits for sessions in flight (`5s`, `2m`). |
| `gateway.rows.enabled`                                          | Serve the shared Pods rows (default on).                                                       |
| `gateway.clientCertificates.enabled`                            | Accept client certificates and impersonate their users (default off).                          |
| `gateway.autoscaling.*`                                         | The replicas and targets of the HPA.                                                           |
| `recorder.enabled`                                              | Record the timeline history (default on).                                                      |
| `recorder.retention`, `recorder.maxEntries`, `recorder.maxSize` | How long and how much history is kept.                                                         |
| `recorder.secretData`                                           | Read Secrets in full to tell which keys changed (default on); off reads only their metadata.   |
| `recorder.persistence.*`                                        | The recorder's volume: storage class and size.                                                 |
| `tls.*`                                                         | Where the certificate comes from.                                                              |
| `serviceMonitor.enabled`, `networkPolicy.enabled`               | Prometheus scraping and network policies.                                                      |

## Scaling

The gateway keeps no state, so any replica serves any request, and the HPA
adds replicas on CPU and memory by default. A metrics server (or another
provider of the resource metrics API) must run in the cluster for the HPA to
act. With a Prometheus adapter, the HPA can also scale on the number of open
connections per replica (`gateway.autoscaling.activeConnections`).

Clients keep their connections open for a long time: watches, terminals and
the rows stream. So that new replicas get work, each connection has a maximum
age (`gateway.maxConnectionAge`, with a random spread of a tenth):

- a watch is ended by the API server, cleanly between two events, by the
  time its connection reaches its age, and the client watches again from
  where it was;
- the next response on a connection past its age closes it (over HTTP/2, the
  server sends GOAWAY and closes it once its streams have ended), so the
  client opens a new connection, which the Service may give to another
  replica;
- the rows stream ends too, and the app loads the rows again;
- terminals, `exec`, `attach` and port forwards are not cut at their age;
  they end when the replica stops, after the drain below, or when the
  connection breaks.

When a gateway replica stops (an upgrade, a node drain, a scale-down), it first
reports itself not ready for `gateway.shutdownDelay`, so that the Service stops
sending it connections. Then it ends its watches and rows streams, which the
apps start again on another replica, and waits up to `gateway.shutdownTimeout`
for the requests and the `exec`, `attach` and port-forward sessions in flight.
Sessions still open at the end of the timeout are cut. A replica without
sessions does not wait: it exits when the last request has ended, a few seconds
after it stopped being ready.

The timeout is two minutes, so that a terminal or a port forward that ends
within two minutes survives a rollout or a scale-down. The cost: an old
replica stays Terminating for up to two minutes while sessions are open on it,
and a node drain waits for it, replica by replica, because of the
PodDisruptionBudget. Lower `gateway.shutdownTimeout` to roll out faster at the
cost of cutting longer sessions. A session that is cut ends with the client's
own message: `kubectl exec` prints `close 1006`, `kubectl port-forward` "lost
connection to pod", and `kubectl logs -f` just ends. The app's own views start
again by themselves. Keep `gateway.terminationGracePeriodSeconds` at least five
seconds above the delay and the timeout together; it is 130 seconds.

Each gateway replica keeps its own copy of the pods' rows, so memory grows
with the size of the cluster rather than with the number of users. The
recorder's memory does not hold whole objects: its caches keep only the fields
it compares.

### The size of the history

`recorder.maxSize` bounds the bytes of the records the recorder keeps. When the
recorder finds the store over it, it prunes the oldest records within seconds
(at most once every ten seconds), not at the next five-minute round. The limit
counts the records alone: the store also holds indexes of them, about as much
again, and the file of the database does not shrink when records are removed;
it only stops growing. Size the volume for roughly three times `maxSize`.
Compacting the file at start is not done yet.

## Security

- The server runs with a restricted security context, as a non-root user, on
  a read-only file system.
- The gateway's own rights are to review tokens and access, to list and watch
  pods and namespaces for the shared rows (it keeps the names of the namespaces
  only), and, in the client certificate mode only, to
  impersonate the users and groups you allow.
- The recorder reads, cluster-wide, the kinds the timeline records. It never
  writes to the cluster other than its Lease. It never stores the values of
  Secrets: it keeps hashes of them in memory, to tell which keys changed, and
  stores only the names of the keys. Of ConfigMaps it stores hashes of the
  values. Of Helm releases it reads only the labels of their Secrets.
- The recorder answers only the gateway, which authenticates with a
  ServiceAccount token meant for the recorder alone, and filters what it
  returns by each user's RBAC.
- The marker holds only the address, version, features and CA certificate of
  the server.

## Monitoring

Both components serve `/metrics`, `/healthz` and `/readyz` on port 8081.
Among the metrics:

- `freelens_gateway_active_connections`: open connections, including those of
  terminals and port forwards;
- `freelens_gateway_active_watches` and `freelens_gateway_rows_streams`;
- `freelens_gateway_upstream_up`: 1 while the API server answers the gateway's
  readiness checks (every 10 seconds);
- `freelens_gateway_requests_total` by endpoint and status;
- `freelens_gateway_rotated_connections_total`: connections closed at their
  maximum age;
- `freelens_recorder_leader`, `freelens_recorder_lag_seconds`,
  `freelens_recorder_queue_records`, `freelens_recorder_dropped_records_total`;
- `freelens_recorder_store_entries`, `freelens_recorder_store_record_bytes`
  and `freelens_recorder_store_file_bytes`, refreshed after the writes, once a
  second at most (the file does not shrink when records are pruned: its space
  is reused, not returned);
- `freelens_recorder_store_write_errors_total`: writes to the store that
  failed; their records count in `freelens_recorder_dropped_records_total`;
- `freelens_recorder_store_resets_total`: times a corrupt history file was
  set aside.

The recorder's `/healthz` fails when it is the leader and has stored nothing
for two minutes although records wait, so that a disk that cannot be written
restarts the pod. When the recorder cannot open its store or its history API,
or the store fails while it records, it logs the error, releases the lease and
exits, and the pod restarts (and, while the cause lasts, backs off); the other
replica, if any, takes the lease over at once rather than after the lease
expires.

## The server's endpoints

Besides the Kubernetes API, the gateway serves:

- `GET /freelens/v1/healthz`: whether it answers, without credentials. It
  answers 503 with `"status": "upstream-unavailable"` when its API server has
  failed its readiness checks for 20 seconds, so that apps go back to the API
  server; the pod's `/readyz` follows it;
- `GET /freelens/v1/rows` and `GET /freelens/v1/rows/watch`: the shared Pods
  rows, in the protocol of the app's rows service, with the header
  `X-Freelens-Rows-Epoch` that names the replica's stream;
- `GET /freelens/v1/timeline?namespace=&kind=&name=&since=&until=&limit=`:
  `{ "entries": [...], "oldest": "<time>", "truncated": true }`, the entries
  newest first, where `kind` is the kind of the object, `since` and `until` are
  RFC 3339 times, `limit` is at most 2000, `oldest` is the time of the oldest
  entry the server holds, and `truncated` is present, true, when more entries
  matched than the answer holds: `oldest` then says nothing of how far back the
  answer reaches.

## Limits

- A user's access to the shared rows is checked again every half minute while
  the rows stream is open, and so is the token: a change of access or a revoked
  token ends the stream, and the app loads the rows again. The answers of the
  token review and the access review are kept for `gateway.authorizationCacheTTL`
  (30 seconds), so a revoked token still gets rows and timeline for that long.
- The recorder answers at most four history queries at once; another is told
  to retry after a second, which the gateway reports as a 503.
- The history starts when the recorder first runs. It records what changes
  from then on, and what changed while it was not running only as far as the
  cluster still shows it: a change to a Secret while the recorder was down is
  known by the keys that came or went, not by the values that changed.
- A history file that is corrupt, for example cut short by a full or failing
  disk, is not read: the recorder renames it to `timeline.db.corrupt-<time>`
  next to it, keeps only the newest such file, logs it, and starts with an
  empty history. A file that is only locked by another process, or that
  cannot be read, is not set aside: the recorder reports the error and exits.
- An object deleted while the recorder was not running is recorded once, dated
  at the recorder's next start, with the time it was last known alive and the
  time of the start in its detail. The recorder is ready, and the sweep for
  such objects runs, only after it has handled the first list of every kind.
- Records that the store cannot take within a second are dropped and counted;
  the last known state of objects is never dropped, so a slow store slows the
  recorder down instead.
- Repeated warnings are counted per object, reason and message: after a
  recorder restart, a warning that goes on starts a new entry.
- A second recorder replica waits for the Lease, but has its own empty volume:
  keep one replica.
- The server does not change how the app records its own changes: change
  records are still written by the app with your credentials.
