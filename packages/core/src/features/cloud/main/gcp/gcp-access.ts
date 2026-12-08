/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { trimStderr } from "../../common/redact";
import { CloudUnavailableError } from "../../common/unavailable";
import { textOf } from "../cloud-fetch";

import type { CloudPurpose } from "../../common/clouds";
import type { GcpTarget } from "../../common/target";
import type { CloudUnavailable } from "../../common/unavailable";
import type { CloudFetch, CloudRequestInit, CloudResponse } from "../cloud-fetch";
import type { CloudCallUnits, CloudGate } from "../cloud-gate";
import type { RunCommand } from "../run-command";

/** How long gcloud may take to hand out a token; it never gets a terminal to ask anything on. */
export const gcloudTimeoutMs = 30_000;
/** A token is used until this long before it expires, so that it does not expire on the way. */
const tokenMarginMs = 60_000;

export interface GcpAccessDependencies {
  readonly gate: CloudGate;
  readonly fetch: CloudFetch;
  readonly run: RunCommand;
  /** The process's environment, which the login shell's is merged into. */
  readonly env: () => Readonly<Record<string, string | undefined>>;
  readonly shellReady: () => Promise<void>;
  readonly exists: (path: string) => boolean;
  readonly platform: NodeJS.Platform;
  readonly now: () => number;
  readonly timeoutMs?: number;
}

/** A Google API answered with an error status. */
export class GcpHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = `GcpHttp${status}`;
  }
}

const reauth = /invalid_grant|invalid_rapt|reauth|refresh token|token has been expired or revoked/i;

/** Why getting a token or a Google API call failed, in the terms the views show. */
export const classifyGcpError = (error: unknown, target: GcpTarget, permission?: string): CloudUnavailable => {
  if (error instanceof CloudUnavailableError) {
    return error.unavailable;
  }

  const login = target.applicationDefault ? "gcloud auth application-default login" : "gcloud auth login";

  if (error instanceof GcpHttpError) {
    if (error.status === 401) {
      return {
        reason: "credentials-expired",
        message: "Google Cloud refused the token of the gcloud account as expired.",
        fix: { kind: "command", text: login },
      };
    }

    if (error.status === 403 && /quota project/i.test(error.message)) {
      return {
        reason: "cloud-denied",
        message: `Google Cloud needs a quota project for these credentials: ${error.message}`,
        fix: {
          kind: "command",
          text: `gcloud auth application-default set-quota-project ${target.project ?? "<project>"}`,
        },
      };
    }

    if (error.status === 403) {
      return {
        reason: "cloud-denied",
        message: `Google Cloud denied the call${permission ? `: grant ${permission}` : ""}. ${error.message}`.trim(),
      };
    }

    return { reason: "unreachable", message: `The Google Cloud call failed (${error.status}): ${error.message}` };
  }

  const message = error instanceof Error ? error.message : String(error);

  return {
    reason: "unreachable",
    message: `Google Cloud could not be reached: ${trimStderr(message, { maxLines: 1, maxChars: 200 })}`,
  };
};

const googleErrorMessage = (response: CloudResponse) => {
  try {
    const parsed = JSON.parse(textOf(response)) as { error?: { message?: string } };

    return parsed.error?.message ?? "";
  } catch {
    return "";
  }
};

/**
 * Everything Google Cloud of one cluster. Tokens come from gcloud, run with the environment of the
 * kubeconfig's gke-gcloud-auth-plugin, which is the account the plugin uses: `config-helper` for a
 * gcloud account (the token with its expiry, kept until then), or Application Default Credentials
 * when the plugin uses those (no expiry is given, so the token is not kept).
 */
export class GcpClusterAccess {
  private held: { token: string; expiresAt: number } | undefined;
  private pending: Promise<string> | undefined;

  constructor(
    readonly cluster: { readonly id: string; readonly name: string },
    readonly target: GcpTarget,
    private readonly dependencies: GcpAccessDependencies,
  ) {}

  private gcloud(args: readonly string[]) {
    const directory = this.target.pluginDirectory;
    const windows = this.dependencies.platform === "win32";
    const nextToPlugin = directory ? `${directory}${windows ? "\\gcloud.cmd" : "/gcloud"}` : undefined;
    const command = nextToPlugin && this.dependencies.exists(nextToPlugin) ? nextToPlugin : "gcloud";
    const env = { ...this.dependencies.env(), ...this.target.env, CLOUDSDK_CORE_DISABLE_PROMPTS: "1" };
    const options = { env, timeoutMs: this.dependencies.timeoutMs ?? gcloudTimeoutMs };

    // A .cmd is not run without a shell on Windows; the arguments are Freelens's own, never the kubeconfig's.
    return windows
      ? this.dependencies.run("cmd.exe", ["/d", "/s", "/c", command, ...args], options)
      : this.dependencies.run(command, args, options);
  }

  private async fetchToken(): Promise<string> {
    await this.dependencies.shellReady();

    const args = this.target.applicationDefault
      ? ["auth", "application-default", "print-access-token"]
      : ["config", "config-helper", "--format=json"];
    let result: Awaited<ReturnType<RunCommand>>;

    try {
      result = await this.gcloud(args);
    } catch (error) {
      throw new CloudUnavailableError({
        reason: "no-credentials",
        message: `gcloud could not be run: ${(error as NodeJS.ErrnoException).code === "ENOENT" ? "it is not installed, or not on the PATH of the login shell" : String(error)}.`,
      });
    }

    const login = this.target.applicationDefault ? "gcloud auth application-default login" : "gcloud auth login";

    if (result.timedOut || result.code !== 0) {
      const stderr = trimStderr(result.stderr);

      throw new CloudUnavailableError({
        reason: result.timedOut || reauth.test(result.stderr) ? "credentials-expired" : "no-credentials",
        message: result.timedOut
          ? `gcloud did not hand out a token within ${Math.round((this.dependencies.timeoutMs ?? gcloudTimeoutMs) / 1000)} s.`
          : "gcloud could not hand out a token for the plugin's account.",
        fix: { kind: "command", text: login },
        ...(stderr ? { stderr } : {}),
      });
    }

    if (this.target.applicationDefault) {
      return result.stdout.trim();
    }

    const parsed = JSON.parse(result.stdout) as { credential?: { access_token?: string; token_expiry?: string } };
    const token = parsed.credential?.access_token;
    const expiresAt = Date.parse(parsed.credential?.token_expiry ?? "");

    if (!token) {
      throw new CloudUnavailableError({
        reason: "no-credentials",
        message: "gcloud handed out no token.",
        fix: { kind: "command", text: login },
      });
    }

    if (Number.isFinite(expiresAt)) {
      this.held = { token, expiresAt };
    }

    return token;
  }

  /** A token for the plugin's account; one request for it at a time. */
  async token(): Promise<string> {
    if (this.held && this.held.expiresAt - tokenMarginMs > this.dependencies.now()) {
      return this.held.token;
    }

    this.held = undefined;
    this.pending ??= this.fetchToken().finally(() => {
      this.pending = undefined;
    });

    return this.pending;
  }

  /** A Google API call through the gate, its JSON answer, or a `GcpHttpError`. */
  async request<Result = unknown>(
    purpose: CloudPurpose,
    url: string,
    init: Omit<CloudRequestInit, "headers"> & { headers?: Record<string, string> } = { method: "GET" },
    units: CloudCallUnits<CloudResponse> = {},
  ): Promise<Result> {
    // The token is asked for inside the gate, so that a refused call runs nothing, not even gcloud.
    const response = await this.dependencies.gate.fetch(
      { cloud: "gcp", purpose, cluster: this.cluster },
      async (requestUrl, requestInit) => {
        const token = await this.token();
        const answer = await this.dependencies.fetch(requestUrl, {
          ...requestInit,
          headers: { ...requestInit.headers, authorization: `Bearer ${token}`, accept: "application/json" },
        });

        if (answer.status >= 400) {
          throw new GcpHttpError(answer.status, googleErrorMessage(answer));
        }

        return answer;
      },
      url,
      init,
      units,
    );

    return JSON.parse(textOf(response)) as Result;
  }

  destroy() {
    this.held = undefined;
  }
}
