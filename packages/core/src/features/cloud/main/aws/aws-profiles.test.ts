/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { awsFilePaths, awsProfileNames, configProfileNames, credentialsProfileNames } from "./aws-profiles";

const config = `
# a comment
[default]
region = eu-west-1

[profile work]
sso_session = corp
sso_account_id = 111122223333
credential_process = /usr/bin/fake --secret not-a-name

[ profile  staging ]   ; spaced
role_arn = arn:aws:iam::111122223333:role/viewer

[sso-session corp]
sso_start_url = https://example.awsapps.com/start

[services local]
`;

const credentials = `[default]
aws_access_key_id = AKIAEXAMPLEEXAMPLE00
aws_secret_access_key = wJalrXUtnFEMIexampleexampleexampleKEY

[ci-bot]
aws_access_key_id = AKIAEXAMPLEEXAMPLE01
`;

describe("the names of the user's AWS profiles", () => {
  it("are the profiles of the config file, not its SSO sessions or services", () => {
    expect(configProfileNames(config)).toEqual(["default", "work", "staging"]);
  });

  it("are every section of the credentials file", () => {
    expect(credentialsProfileNames(credentials)).toEqual(["default", "ci-bot"]);
  });

  it("come from both files, sorted and once each, and never carry a value", async () => {
    const files = { config: "/c", credentials: "/k" };
    const names = await awsProfileNames(async (path) => (path === "/c" ? config : credentials), files);

    expect(names).toEqual(["ci-bot", "default", "staging", "work"]);
    expect(JSON.stringify(names)).not.toMatch(/AKIA|secret|arn:|https:/);
  });

  it("are none when the files are missing", async () => {
    expect(await awsProfileNames(async () => undefined, { config: "/c", credentials: "/k" })).toEqual([]);
  });

  it("are read where the environment says, else in ~/.aws", () => {
    expect(awsFilePaths({}, "/home/u")).toEqual({
      config: "/home/u/.aws/config",
      credentials: "/home/u/.aws/credentials",
    });
    expect(awsFilePaths({ AWS_CONFIG_FILE: "/w/c", AWS_SHARED_CREDENTIALS_FILE: "/w/k" }, "/home/u")).toEqual({
      config: "/w/c",
      credentials: "/w/k",
    });
  });
});
