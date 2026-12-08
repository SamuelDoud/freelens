/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { trimStderr } from "../../common/redact";
import { CloudUnavailableError } from "../../common/unavailable";
import { textOf } from "../cloud-fetch";

import type { CloudPurpose } from "../../common/clouds";
import type { AzureTarget } from "../../common/target";
import type { CloudFetch, CloudResponse } from "../cloud-fetch";
import type { CloudCallUnits, CloudGate } from "../cloud-gate";
import type { RunCommand } from "../run-command";

export const azTimeoutMs = 30_000;
/** A token is used until five minutes before it expires, as az itself does. */
const tokenMarginMs = 5 * 60_000;
const managementResource = "https://management.azure.com/";

export interface AzureAccessDependencies {
  readonly gate: CloudGate;
  readonly fetch: CloudFetch;
  readonly run: RunCommand;
  readonly env: () => Readonly<Record<string, string | undefined>>;
  readonly shellReady: () => Promise<void>;
  readonly platform: NodeJS.Platform;
  readonly now: () => number;
  readonly timeoutMs?: number;
}

/** When an `az account get-access-token` token expires: `expires_on` in seconds, or the older local `expiresOn`. */
export const azureTokenExpiry = (answer: { expires_on?: number | string; expiresOn?: string }): number | undefined => {
  const seconds = Number(answer.expires_on);

  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds * 1000;
  }

  const parsed = Date.parse(answer.expiresOn ?? "");

  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * Everything Azure of one cluster: a token from the Azure CLI, which the kubeconfig's kubelogin
 * uses with `--login azurecli`, run with the plugin's `AZURE_CONFIG_DIR`, and kept until it expires.
 */
export class AzureClusterAccess {
  private held: { token: string; expiresAt: number } | undefined;

  constructor(
    readonly cluster: { readonly id: string; readonly name: string },
    readonly target: AzureTarget,
    private readonly dependencies: AzureAccessDependencies,
  ) {}

  async token(): Promise<string> {
    if (this.held && this.held.expiresAt - tokenMarginMs > this.dependencies.now()) {
      return this.held.token;
    }

    await this.dependencies.shellReady();

    const args = ["account", "get-access-token", "--resource", managementResource, "--output", "json"];
    const options = {
      env: { ...this.dependencies.env(), ...this.target.env },
      timeoutMs: this.dependencies.timeoutMs ?? azTimeoutMs,
    };
    let result: Awaited<ReturnType<RunCommand>>;

    try {
      result =
        this.dependencies.platform === "win32"
          ? await this.dependencies.run("cmd.exe", ["/d", "/s", "/c", "az", ...args], options)
          : await this.dependencies.run("az", args, options);
    } catch (error) {
      throw new CloudUnavailableError({
        reason: "no-credentials",
        message: `The Azure CLI could not be run: ${String(error)}`,
      });
    }

    if (result.timedOut || result.code !== 0) {
      const stderr = trimStderr(result.stderr);

      throw new CloudUnavailableError({
        reason: "credentials-expired",
        message: "The Azure CLI could not hand out a token.",
        fix: { kind: "command", text: "az login" },
        ...(stderr ? { stderr } : {}),
      });
    }

    const answer = JSON.parse(result.stdout) as { accessToken?: string; expires_on?: number; expiresOn?: string };
    const expiresAt = azureTokenExpiry(answer);

    if (!answer.accessToken) {
      throw new CloudUnavailableError({ reason: "no-credentials", message: "The Azure CLI handed out no token." });
    }

    this.held = expiresAt ? { token: answer.accessToken, expiresAt } : undefined;

    return answer.accessToken;
  }

  /** An Azure Resource Manager call through the gate, and its JSON answer. */
  async request<Result = unknown>(
    purpose: CloudPurpose,
    url: string,
    units: CloudCallUnits<CloudResponse> = {},
  ): Promise<Result> {
    const response = await this.dependencies.gate.fetch(
      { cloud: "azure", purpose, cluster: this.cluster },
      async (requestUrl, init) => {
        const token = await this.token();
        const answer = await this.dependencies.fetch(requestUrl, {
          ...init,
          headers: { ...init.headers, authorization: `Bearer ${token}`, accept: "application/json" },
        });

        if (answer.status >= 400) {
          throw new Error(`Azure answered ${answer.status}: ${textOf(answer).slice(0, 300)}`);
        }

        return answer;
      },
      url,
      { method: "GET" },
      units,
    );

    return JSON.parse(textOf(response)) as Result;
  }

  destroy() {
    this.held = undefined;
  }
}
