/**
 * @vitest-environment node
 */

/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultCloudPreferences } from "../../common/preferences";
import { describeEksCluster } from "../eks/eks-cloud";
import { fakeCloudFetch, fixture, testGate } from "../test-utils/cloud-test-kit";
import { AwsClusterAccess } from "./aws-access";
import { classifyAwsError } from "./aws-errors";

import type { AwsTarget } from "../../common/target";

/**
 * A stand-in for a corporate `credential_process`: each run prints a new key that expires after
 * the lifetime the test sets, and it can fail with a message on stderr, hang, or wait for input.
 */
const fakeProcess = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const read = (name, fallback) => {
  try {
    return readFileSync(join(dir, name), "utf8").trim();
  } catch {
    return fallback;
  }
};
const count = Number(read("count", "0")) + 1;

writeFileSync(join(dir, "count"), String(count));
writeFileSync(join(dir, "pid-" + process.pid), "");

const mode = read("mode", "ok");

if (mode === "fail") {
  process.stderr.write("Error: the SAML assertion of the identity provider has expired\\n");
  process.stderr.write("aws_session_token=IQoJb3JpZ2luX2VjEJr0secret0secret0secret0secret\\n");
  process.exit(1);
} else if (mode === "hang") {
  setTimeout(() => {}, 120000);
} else if (mode === "prompt") {
  process.stdout.write("MFA code: ");
  process.stdin.once("data", () => process.exit(0));
} else {
  const lifetime = Number(read("lifetime", "600"));
  // The test's clock, when it moves one, so that the expiry is on the same clock as the SDK's.
  const now = Number(read("clock", String(Date.now())));

  process.stdout.write(JSON.stringify({
    Version: 1,
    AccessKeyId: "ASIAFAKEKEY" + String(count).padStart(9, "0"),
    SecretAccessKey: "secret-" + count,
    SessionToken: "token-" + count,
    Expiration: new Date(now + lifetime * 1000).toISOString(),
  }));
}
`;

const here = join(import.meta.dirname, "..", "eks");
const workDir = mkdtempSync(join(tmpdir(), "freelens-credential-process-"));
const script = join(workDir, "credential-process.mjs");

writeFileSync(script, fakeProcess);

let stateDir: string;
let target: AwsTarget;

const setMode = (mode: string) => writeFileSync(join(stateDir, "mode"), mode);
const setLifetime = (seconds: number) => writeFileSync(join(stateDir, "lifetime"), String(seconds));
const setClock = (time: number) => writeFileSync(join(stateDir, "clock"), String(time));
const runs = () => (existsSync(join(stateDir, "count")) ? Number(readFileSync(join(stateDir, "count"), "utf8")) : 0);

const setUp = (options: { timeoutMs?: number; enabled?: boolean } = {}) => {
  const kit = testGate({ preferences: () => ({ ...defaultCloudPreferences, enabled: options.enabled ?? true }) });
  const { fetch, requests } = fakeCloudFetch([
    {
      method: "GET",
      url: /^https:\/\/eks\.us-west-2\.amazonaws\.com\/clusters\/prod$/,
      body: fixture(here, "describe-cluster.json"),
    },
  ]);
  const access = new AwsClusterAccess({ id: "c1", name: "prod" }, target, {
    gate: kit.gate,
    fetch,
    shellReady: async () => {},
    credentialsTimeoutMs: options.timeoutMs ?? 10_000,
  });
  const keyIds = () => requests.map(({ headers }) => /Credential=(\w+)\//.exec(headers.authorization ?? "")?.[1]);

  return { access, requests, keyIds, ...kit };
};

beforeEach(() => {
  stateDir = mkdtempSync(join(workDir, "state-"));

  const config = join(stateDir, "config");
  const credentials = join(stateDir, "credentials");

  writeFileSync(config, `[profile work]\ncredential_process = "${process.execPath}" "${script}" "${stateDir}"\n`);
  writeFileSync(credentials, "");
  target = {
    cloud: "aws",
    provider: "eks",
    clusterName: "prod",
    region: "us-west-2",
    profile: "work",
    configFile: config,
    credentialsFile: credentials,
    source: "kubeconfig",
    tiedBy: "aws eks get-token, profile work",
  };
});

afterEach(() => {
  vi.useRealTimers();

  // A process that hung or waited for input is ended with the test, as Freelens leaves it to the SDK.
  for (const name of readdirSync(stateDir).filter((each) => each.startsWith("pid-"))) {
    try {
      process.kill(Number(name.slice(4)), "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

afterAll(() => rmSync(workDir, { recursive: true, force: true }));

describe("AWS credentials from the profile's credential_process, through the SDK's own chain", () => {
  it("signs with what the process printed, and runs it again only once its credentials near their expiry", async () => {
    const { access, keyIds } = setUp();

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    setClock(Date.now());

    await describeEksCluster(access, "identity");
    await describeEksCluster(access, "identity");

    expect(runs()).toBe(1);
    expect(keyIds()).toEqual(["ASIAFAKEKEY000000001", "ASIAFAKEKEY000000001"]);

    // Ten minutes of lifetime: six minutes on, the SDK takes them as expiring and asks the process again.
    vi.setSystemTime(Date.now() + 6 * 60_000);
    setClock(Date.now());
    await describeEksCluster(access, "identity");

    expect(runs()).toBe(2);
    expect(keyIds()[2]).toBe("ASIAFAKEKEY000000002");
  });

  it("never keeps credentials past their expiration: short-lived ones are asked for again for each call", async () => {
    setLifetime(2);

    const { access, keyIds } = setUp();

    for (let call = 0; call < 3; call += 1) {
      const before = runs();

      await describeEksCluster(access, "identity");

      // The SDK asks again for credentials that come back already inside its refresh window.
      expect(runs()).toBeGreaterThan(before);
      expect(keyIds()[call]).toBe(`ASIAFAKEKEY${String(runs()).padStart(9, "0")}`);
    }
  });

  it("refuses credentials that the process says have already expired", async () => {
    setLifetime(-60);

    const { access, requests } = setUp();
    const error = await describeEksCluster(access, "identity").catch((caught: unknown) => caught);

    expect(requests).toHaveLength(0);
    expect(classifyAwsError(error, target)).toMatchObject({
      reason: "credentials-expired",
      message: "The credential_process of the AWS profile work failed.",
    });
  });

  it("shows the profile and the process's stderr when it fails, without what looks like a secret", async () => {
    setMode("fail");

    const { access, requests, usage } = setUp();
    const error = await describeEksCluster(access, "identity").catch((caught: unknown) => caught);
    const unavailable = classifyAwsError(error, target);

    expect(requests).toHaveLength(0);
    expect(unavailable.reason).toBe("credentials-expired");
    expect(unavailable.message).toBe("The credential_process of the AWS profile work failed.");
    expect(unavailable.stderr).toContain("Error: the SAML assertion of the identity provider has expired");
    expect(unavailable.stderr).toContain("aws_session_token=[redacted]");
    expect(unavailable.stderr).not.toContain("IQoJ");
    expect(usage.state().recent[0]).toMatchObject({ operation: "eks:DescribeCluster", result: "error" });
  });

  it.each(["hang", "prompt"])("ends a process that does not answer (%s) at the timeout, and says so", async (mode) => {
    setMode(mode);

    const { access, requests } = setUp({ timeoutMs: 1_500 });
    const started = Date.now();
    const error = await describeEksCluster(access, "identity").catch((caught: unknown) => caught);

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(requests).toHaveLength(0);
    expect(classifyAwsError(error, target)).toEqual({
      reason: "credentials-expired",
      message:
        "The credentials of the AWS profile work took longer than 2 s: its credential_process or SSO did not answer.",
    });
  });

  it("runs nothing while cloud integration is off: not even the credential process", async () => {
    const { access, requests } = setUp({ enabled: false });

    await expect(describeEksCluster(access, "identity")).rejects.toThrow(/Cloud integration is off/);
    expect(runs()).toBe(0);
    expect(requests).toHaveLength(0);
  });

  it("forgets the credentials it held when the cluster's access is let go", async () => {
    const { access } = setUp();

    await describeEksCluster(access, "identity");
    access.destroy();
    await describeEksCluster(access, "identity");

    expect(runs()).toBe(2);
  });
});

describe("an SSO session that ended", () => {
  it("is matched by the error's name and `aws sso login`, and gives the command", () => {
    const error = Object.assign(
      new Error(
        "The SSO session token associated with profile=work was not found or is invalid. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
      ),
      { name: "CredentialsProviderError" },
    );

    expect(classifyAwsError(error, target)).toEqual({
      reason: "credentials-expired",
      message: "The SSO session of the AWS profile work has expired.",
      fix: { kind: "command", text: "aws sso login --profile work" },
    });
  });
});

describe("a profile whose keys aws-vault or granted keeps", () => {
  it("says how to hand them to the SDK through a credential_process", () => {
    const error = Object.assign(
      new Error("Could not resolve credentials using profile: [work] in configuration/credentials file(s)."),
      {
        name: "CredentialsProviderError",
      },
    );

    expect(classifyAwsError(error, { ...target, credentialWrapper: "aws-vault" }).message).toContain(
      "give the profile `credential_process = aws-vault export --format=json work`",
    );
    expect(classifyAwsError(error, { ...target, credentialWrapper: "granted" }).message).toContain(
      "`credential_process = granted credential-process --profile work`",
    );
    expect(classifyAwsError(error, target).message).not.toContain("credential_process =");
  });
});
