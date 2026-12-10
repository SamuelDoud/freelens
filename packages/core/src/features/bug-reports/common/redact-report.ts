/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { redactSecrets } from "../../cloud/common/redact";

/** What names this user's clusters and machine, to take out of what the app collected. */
export interface ReportIdentifiers {
  /** Names, ids and kubeconfig context names of the catalog's clusters */
  readonly clusterNames: readonly string[];
  /** The kubeconfig files the clusters come from */
  readonly paths: readonly string[];
  readonly homeDirectory?: string;
  readonly userName?: string;
}

const maxKnownIdentifiers = 2000;
const shortestKnownIdentifier = 3;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A name stands alone when no letter, digit, dash or underscore touches it. */
const standingAlone = (alternatives: readonly string[]) =>
  new RegExp(`(?<![A-Za-z0-9_-])(?:${alternatives.map(escapeRegExp).join("|")})(?![A-Za-z0-9_-])`, "g");

const ipv4 = /(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.])/g;
const ipv6Full = /(?<![\w:])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![\w:])/g;
const ipv6Compressed = /(?<![\w:])(?:[0-9a-fA-F]{1,4}:){1,6}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5})?(?![\w:])/g;
const urlHost = /\b((?:https?|wss?):\/\/)(\[[0-9a-fA-F:]+\]|[^\s/:?#[\]"'<>]+)/g;
const email = /(?<![\w.%+-])[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g;
const secretData = /("(?:data|stringData)"\s*:\s*)\{[^{}]*\}/g;

// A bare name with one of these endings is a host. Stack frames ("Object.start") and files
// ("main.js") end otherwise, so they stay.
const hostEndings =
  "com|net|org|io|dev|cloud|local|internal|lan|corp|home|sh|co|us|uk|de|eu|ai|cn|jp|fr|nl|ca|au|in|br|gov|edu|biz|info|tech|xyz|svc";
const bareHost = new RegExp(
  `(?<![\\w.@/-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+(?:${hostEndings})(?![\\w-])`,
  "g",
);
// Public names that say what software is involved, not whose
const publicDomains = [
  "k8s.io",
  "kubernetes.io",
  "coreos.com",
  "cert-manager.io",
  "argoproj.io",
  "fluxcd.io",
  "kyverno.io",
  "istio.io",
  "github.com",
  "githubusercontent.com",
  "npmjs.org",
  "freelens.app",
];

const isPublic = (host: string) => {
  const lower = host.toLowerCase();

  return publicDomains.some((domain) => lower === domain || lower.endsWith(`.${domain}`));
};

const isLoopback = (host: string) =>
  host === "localhost" || host === "[::1]" || host.startsWith("127.") || host.endsWith(".localhost");

const countOf = (text: string, needle: string) => text.split(needle).length - 1;

/**
 * Redacts what goes into a report. Secrets go from everything. From what the app collected (logs,
 * stacks, crash details) also emails and, when asked, the names of clusters and hosts, each
 * replaced by a placeholder that stays the same through the report so the log still reads.
 */
export class ReportRedactor {
  secrets = 0;
  identifiers = 0;

  private readonly placeholders = new Map<string, string>();
  private readonly numbers = new Map<string, number>();
  private readonly knownPaths?: RegExp;
  private readonly knownClusters?: RegExp;
  private readonly home?: RegExp;
  private readonly user?: RegExp;

  constructor(
    identifiers: ReportIdentifiers,
    private readonly hideIdentifiers: boolean,
  ) {
    const usable = (names: readonly string[]) =>
      [...new Set(names.map((name) => name.trim()).filter((name) => name.length >= shortestKnownIdentifier))]
        .slice(0, maxKnownIdentifiers)
        .sort((a, b) => b.length - a.length);

    const paths = usable(
      identifiers.paths.flatMap((path) => [path, path.replaceAll("\\", "/"), path.replaceAll("\\", "\\\\")]),
    );
    const clusters = usable(identifiers.clusterNames);

    this.knownPaths = paths.length ? new RegExp(paths.map(escapeRegExp).join("|"), "g") : undefined;
    this.knownClusters = clusters.length ? standingAlone(clusters) : undefined;

    const home = identifiers.homeDirectory;

    if (home && home.length >= shortestKnownIdentifier) {
      const forms = usable([home, home.replaceAll("\\", "/"), home.replaceAll("\\", "\\\\")]);

      this.home = new RegExp(forms.map(escapeRegExp).join("|"), "g");
    }

    if (identifiers.userName && identifiers.userName.length >= shortestKnownIdentifier) {
      this.user = standingAlone([identifiers.userName]);
    }
  }

  /** Text the user typed: only secrets go. */
  typed(text: string): string {
    return this.withoutSecrets(text);
  }

  /** Text the app collected. */
  collected(text: string): string {
    let result = this.withoutSecrets(text);

    if (/"kind"\s*:\s*"Secret"/.test(result)) {
      result = result.replace(secretData, (_match, prefix: string) => {
        this.secrets++;

        return `${prefix}"[redacted]"`;
      });
    }

    result = result.replace(email, () => {
      this.identifiers++;

      return "<email>";
    });

    return this.hideIdentifiers ? this.withoutIdentifiers(result) : result;
  }

  private withoutSecrets(text: string): string {
    const result = redactSecrets(text);

    this.secrets += Math.max(0, countOf(result, "[redacted]") - countOf(text, "[redacted]"));

    return result;
  }

  private placeholder(kind: string, value: string): string {
    const key = `${kind}\u0000${value}`;
    let placeholder = this.placeholders.get(key);

    if (!placeholder) {
      const number = (this.numbers.get(kind) ?? 0) + 1;

      this.numbers.set(kind, number);
      placeholder = `<${kind}-${number}>`;
      this.placeholders.set(key, placeholder);
    }
    this.identifiers++;

    return placeholder;
  }

  private withoutIdentifiers(text: string): string {
    let result = text;

    if (this.knownPaths) {
      result = result.replace(this.knownPaths, (path) => this.placeholder("kubeconfig", path));
    }
    if (this.knownClusters) {
      result = result.replace(this.knownClusters, (name) => this.placeholder("cluster", name));
    }
    if (this.home) {
      result = result.replace(this.home, () => {
        this.identifiers++;

        return "~";
      });
    }
    if (this.user) {
      result = result.replace(this.user, () => {
        this.identifiers++;

        return "<user>";
      });
    }

    result = result.replace(urlHost, (match, scheme: string, host: string) =>
      isLoopback(host) || isPublic(host) || host.startsWith("<") ? match : `${scheme}${this.placeholder("host", host)}`,
    );
    result = result.replace(ipv6Full, (ip) => this.placeholder("ip", ip));
    result = result.replace(ipv6Compressed, (ip) => this.placeholder("ip", ip));
    result = result.replace(ipv4, (ip) =>
      ip.startsWith("127.") || ip === "0.0.0.0" ? ip : this.placeholder("ip", ip),
    );
    result = result.replace(bareHost, (host) =>
      isPublic(host) || isLoopback(host) ? host : this.placeholder("host", host),
    );

    return result;
  }
}
