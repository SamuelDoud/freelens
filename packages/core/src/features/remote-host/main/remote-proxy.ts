/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import net from "node:net";
import { isValidRemoteHost } from "../common/remote-host";

import type { SelfSignedCert } from "../../../common/certificate/certificate";

export interface RemoteProxyOptions {
  /** The ssh destination. */
  readonly host: string;
  /** The proxy binary on the remote host; a leading "~/" is its home. */
  readonly proxyPath: string;
  /** The kubeconfig on the remote host; a leading "~/" is its home. */
  readonly kubeconfig: string;
  readonly context: string;
  readonly apiPrefix: string;
}

/** Options for every ssh this feature runs: never ask a question, notice a dead connection. */
const sshOptions = ["-T", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];

/** Quotes a value for the POSIX shell of the remote host. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * What the remote shell runs. The certificate and its key arrive on stdin, one base64 line each,
 * so that they appear neither in the remote process list nor in a file. The proxy runs in the
 * background, and the script waits for stdin to end, which is when the local ssh exits, however
 * it exits: then it stops the proxy, so that nothing stays running on the remote host.
 */
export const remoteProxyScript = [
  'P="$1"; KC="$2"',
  'case "$P" in "~/"*) P="$HOME/${P#"~/"}";; esac',
  'case "$KC" in "~/"*) KC="$HOME/${KC#"~/"}";; esac',
  "IFS= read -r key; IFS= read -r cert",
  'export KUBECONFIG="$KC" FREELENS_PROXY_CONTEXT="$3" FREELENS_PROXY_API_PREFIX="$4"',
  `export FREELENS_PROXY_KEY="$(printf '%s' "$key" | base64 -d)"`,
  `export FREELENS_PROXY_CERT="$(printf '%s' "$cert" | base64 -d)"`,
  'cd "$(dirname "$KC")" || exit 1',
  '"$P" proxy --kubeconfig "$KC" & pid=$!',
  "cat >/dev/null",
  'kill "$pid" 2>/dev/null',
  'wait "$pid"',
].join("\n");

/** The arguments of the ssh that runs the proxy on the remote host. */
export const remoteProxyArgs = (options: RemoteProxyOptions): string[] => {
  if (!isValidRemoteHost(options.host)) {
    throw new Error(`Not an ssh destination: ${JSON.stringify(options.host)}`);
  }

  const command = [
    "sh",
    "-c",
    remoteProxyScript,
    "freelens-remote-proxy",
    options.proxyPath,
    options.kubeconfig,
    options.context,
    options.apiPrefix,
  ]
    .map(shellQuote)
    .join(" ");

  return [...sshOptions, options.host, command];
};

/** The first lines the remote proxy script reads. The ssh's stdin then stays open. */
export const remoteProxyStdin = (certificate: SelfSignedCert): string =>
  `${Buffer.from(certificate.private).toString("base64")}\n${Buffer.from(certificate.cert).toString("base64")}\n`;

/**
 * The arguments of the ssh that forwards a local port to the proxy's port on the remote host. It
 * runs `cat` on the remote host rather than nothing (`-N`): when this process ends, however it
 * ends, the ssh's stdin closes, `cat` ends, and so does the tunnel. With `-N` it would outlive us.
 */
export const tunnelArgs = (host: string, localPort: number, remotePort: number): string[] => {
  if (!isValidRemoteHost(host)) {
    throw new Error(`Not an ssh destination: ${JSON.stringify(host)}`);
  }

  return [
    ...sshOptions,
    "-o",
    "ExitOnForwardFailure=yes",
    "-L",
    `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
    host,
    "cat >/dev/null",
  ];
};

/** A port on 127.0.0.1 that nothing listens on now. */
export const findFreeLocalPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;

      server.close(() => resolve(port));
    });
  });
