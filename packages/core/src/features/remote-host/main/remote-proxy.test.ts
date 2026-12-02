/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isValidRemoteHost } from "../common/remote-host";
import { remoteProxyArgs, remoteProxyScript, remoteProxyStdin, shellQuote, tunnelArgs } from "./remote-proxy";

const certificate = {
  private: "-----BEGIN KEY-----\nsecret key\n-----END KEY-----\n",
  public: "",
  cert: "-----CERT-----\n",
};

describe("remote host destinations", () => {
  it.each(["me@devvm", "devvm", "me@192.168.10.242", "alias-from-ssh-config"])("accepts %s", (host) => {
    expect(isValidRemoteHost(host)).toBe(true);
  });

  it.each(["-oProxyCommand=touch /tmp/x", "", "me @devvm", " me@devvm"])("refuses %j", (host) => {
    expect(isValidRemoteHost(host)).toBe(false);
    expect(() => remoteProxyArgs({ host, proxyPath: "p", kubeconfig: "k", context: "c", apiPrefix: "/a" })).toThrow();
    expect(() => tunnelArgs(host, 1, 2)).toThrow();
  });
});

describe("the ssh of the remote proxy", () => {
  it("asks no question, passes the destination once, and quotes the remote command", () => {
    const args = remoteProxyArgs({
      host: "me@devvm",
      proxyPath: "~/bin/proxy",
      kubeconfig: "/home/me/.kube/config",
      context: "it's prod",
      apiPrefix: "/abc",
    });

    expect(args).toContain("BatchMode=yes");
    expect(args.filter((arg) => arg === "me@devvm")).toHaveLength(1);
    expect(args.at(-1)).toContain(shellQuote("it's prod"));
    expect(args.at(-1)).not.toContain("secret key");
  });

  it("forwards only 127.0.0.1 of both ends", () => {
    expect(tunnelArgs("devvm", 4000, 5000)).toEqual(expect.arrayContaining(["-L", "127.0.0.1:4000:127.0.0.1:5000"]));
  });

  it("keeps the tunnel tied to this process: a remote command that ends with stdin, no -N", () => {
    const args = tunnelArgs("devvm", 4000, 5000);

    expect(args).not.toContain("-N");
    expect(args.at(-1)).toBe("cat >/dev/null");
  });
});

describe("the remote proxy script", () => {
  // Runs the script as the remote shell would, with a fake proxy that writes what it got and waits.
  const run = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "remote-proxy-"));
    const proxy = path.join(dir, "fake-proxy");
    const seen = path.join(dir, "seen");

    // The script works in the directory of the kubeconfig, as the local proxy does.
    mkdirSync(path.join(dir, "kube"));

    writeFileSync(
      proxy,
      [
        "#!/bin/sh",
        `printf '%s|%s|%s|%s|%s' "$1 $2 $3" "$FREELENS_PROXY_CONTEXT" "$FREELENS_PROXY_API_PREFIX" "$FREELENS_PROXY_KEY" "$KUBECONFIG" > ${shellQuote(seen)}`,
        'echo "starting to serve on 127.0.0.1:43210"',
        `trap 'touch ${shellQuote(`${seen}.stopped`)}; exit 0' TERM`,
        "while true; do sleep 0.05; done",
      ].join("\n"),
    );
    chmodSync(proxy, 0o755);

    const child = spawn(
      "sh",
      ["-c", remoteProxyScript, "freelens-remote-proxy", proxy, "~/kube/config", "ctx", "/abc"],
      {
        env: { ...process.env, HOME: dir },
      },
    );

    child.stdin.write(remoteProxyStdin(certificate));

    return { child, seen, home: dir };
  };

  it("starts the proxy with the decoded key and certificate, and stops it when stdin ends", async () => {
    const { child, seen, home } = run();
    const firstLine = await new Promise<string>((resolve) =>
      child.stdout.once("data", (data) => resolve(String(data))),
    );

    expect(firstLine).toContain("starting to serve on 127.0.0.1:43210");

    const [args, context, prefix, key, kubeconfig] = readFileSync(seen, "utf8").split("|");

    expect(args).toBe(`proxy --kubeconfig ${home}/kube/config`);
    expect(context).toBe("ctx");
    expect(prefix).toBe("/abc");
    expect(key).toBe(certificate.private.trimEnd());
    expect(kubeconfig).toBe(`${home}/kube/config`);

    child.stdin.end();
    await new Promise((resolve) => child.once("exit", resolve));
    expect(existsSync(`${seen}.stopped`)).toBe(true);
  });
});
