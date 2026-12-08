/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { eksTokenCommand, shellWords } from "./eks-token-command";

const token = (command: string, args: string[], env: Record<string, string> = {}) =>
  eksTokenCommand({ command, args, env });

const getToken = ["eks", "get-token", "--cluster-name", "prod", "--region", "eu-west-1"];

describe("the EKS token command of a kubeconfig", () => {
  it("is aws eks get-token, by any path and on Windows", () => {
    for (const command of ["aws", "/usr/local/bin/aws", "C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe", "aws.cmd"]) {
      expect(token(command, [...getToken, "--profile", "work"])).toMatchObject({
        tool: "aws",
        clusterName: "prod",
        region: "eu-west-1",
        profile: "work",
        description: "aws eks get-token",
      });
    }
  });

  it("is aws-iam-authenticator token", () => {
    expect(token("aws-iam-authenticator", ["token", "-i", "prod", "-r", "arn:aws:iam::1:role/r"])).toMatchObject({
      tool: "aws-iam-authenticator",
      clusterName: "prod",
      roleArn: "arn:aws:iam::1:role/r",
    });
  });

  it("is found inside aws-vault exec, with aws-vault's profile", () => {
    expect(token("aws-vault", ["exec", "work", "--", "aws", ...getToken])).toMatchObject({
      profile: "work",
      clusterName: "prod",
      wrappers: ["aws-vault"],
      description: "aws eks get-token via aws-vault",
    });
    expect(
      token("aws-vault", [
        "--backend=file",
        "exec",
        "--duration",
        "1h",
        "--region",
        "us-east-1",
        "work",
        "aws",
        "eks",
        "get-token",
        "--cluster-name",
        "prod",
      ]),
    ).toMatchObject({ profile: "work", region: "us-east-1" });
  });

  it("takes the inner --profile and AWS_PROFILE over the wrapper's profile", () => {
    expect(token("aws-vault", ["exec", "outer", "--", "aws", ...getToken, "--profile", "inner"])).toMatchObject({
      profile: "inner",
    });
    expect(token("aws-vault", ["exec", "outer", "--", "aws", ...getToken], { AWS_PROFILE: "env" })).toMatchObject({
      profile: "env",
    });
  });

  it("is found inside granted's assume --exec", () => {
    expect(
      token("assume", ["work", "--exec", "aws eks get-token --cluster-name prod --region eu-west-1"]),
    ).toMatchObject({
      profile: "work",
      clusterName: "prod",
      wrappers: ["assume"],
    });
    expect(token("assume", ["-r", "us-east-1", "-x", "aws eks get-token --cluster-name prod", "work"])).toMatchObject({
      profile: "work",
      region: "us-east-1",
    });
  });

  it("is found behind env, with its variables", () => {
    expect(
      token("/usr/bin/env", [
        "AWS_PROFILE=work",
        "AWS_REGION=eu-west-1",
        "AWS_CONFIG_FILE=/w/config",
        "aws",
        "eks",
        "get-token",
        "--cluster-name",
        "prod",
      ]),
    ).toMatchObject({
      profile: "work",
      region: "eu-west-1",
      env: { AWS_CONFIG_FILE: "/w/config" },
      wrappers: ["env"],
    });
  });

  it("is found in sh -c and bash -lc, with assignments and exec", () => {
    expect(token("sh", ["-c", "aws eks get-token --cluster-name 'prod' --region eu-west-1"])).toMatchObject({
      clusterName: "prod",
      wrappers: ["sh -c"],
    });
    expect(
      token("/bin/bash", ["-lc", 'AWS_PROFILE="my work" exec aws eks get-token --cluster-name prod']),
    ).toMatchObject({ profile: "my work", wrappers: ["bash -c"] });
    expect(
      token("aws-vault", [
        "exec",
        "work",
        "--",
        "sh",
        "-c",
        "env AWS_REGION=eu-west-1 aws eks get-token --cluster-name prod",
      ]),
    ).toMatchObject({ profile: "work", region: "eu-west-1", wrappers: ["aws-vault", "sh -c", "env"] });
  });

  it("is not a command line that does more than get a token, or that only the shell can read", () => {
    for (const line of [
      "aws sso login && aws eks get-token --cluster-name prod",
      "aws eks get-token --cluster-name prod | tee /tmp/token",
      "aws eks get-token --cluster-name $CLUSTER",
      "aws eks get-token --cluster-name `cat name`",
      "aws eks get-token --cluster-name 'prod",
    ]) {
      expect(token("sh", ["-c", line])).toBeUndefined();
    }
  });

  it("is not a wrapper Freelens does not understand, nor aws doing something else", () => {
    expect(token("corp-login", ["prod", "--", "aws", ...getToken])).toBeUndefined();
    expect(token("aws", ["sts", "get-caller-identity"])).toBeUndefined();
    expect(token("aws-vault", ["exec", "work"])).toBeUndefined();
    expect(token("aws-vault", ["login", "work"])).toBeUndefined();
    expect(token("env", ["-S", "aws eks get-token"])).toBeUndefined();
    expect(token("gke-gcloud-auth-plugin", [])).toBeUndefined();
  });

  it("stops after a few wrappers", () => {
    expect(token("env", ["env", "env", "env", "env", "aws", ...getToken])).toBeUndefined();
    expect(token("env", ["env", "env", "aws", ...getToken])).toMatchObject({ clusterName: "prod" });
  });
});

describe("shellWords", () => {
  it("splits on blanks, keeps quoted text whole and unescapes", () => {
    expect(shellWords(` a 'b c'  "d \\"e\\"" f\\ g `)).toEqual(["a", "b c", 'd "e"', "f g"]);
  });

  it("refuses operators, expansions and an open quote", () => {
    expect(shellWords("a; b")).toBeUndefined();
    expect(shellWords('a "$HOME"')).toBeUndefined();
    expect(shellWords("a > b")).toBeUndefined();
    expect(shellWords("a 'b")).toBeUndefined();
  });

  it("keeps a dollar sign inside single quotes", () => {
    expect(shellWords("a '$b'")).toEqual(["a", "$b"]);
  });
});
