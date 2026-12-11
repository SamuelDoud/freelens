/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

interface SecretPattern {
  readonly pattern: RegExp;
  /** Text matched before the secret, which is kept: the name of a `key = value` pair. */
  readonly keepPrefix?: boolean;
  /** A match is redacted only when this holds, to spare paths and words that merely look long. */
  readonly when?: (match: string) => boolean;
  /** The value after the prefix is a secret whatever it looks like: no prose follows this prefix. */
  readonly alwaysValue?: boolean;
}

const looksLikeKeyMaterial = (text: string) => /[A-Z]/.test(text) && /[a-z]/.test(text) && /\d/.test(text);

const secretPatterns: readonly SecretPattern[] = [
  // PEM blocks: private keys and certificates, also inside JSON strings
  { pattern: /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g },
  // kubeconfig fields that hold keys or certificates
  {
    pattern: /((?:client-key-data|client-certificate-data|certificate-authority-data)["']?\s*:\s*["']?)[^\s"',;]+/gi,
    keepPrefix: true,
    alwaysValue: true,
  },
  // Authorization headers of any scheme
  { pattern: /(\bauthorization["']?\s*[:=]\s*["']?(?:[a-z]+\s+)?)[^\s"',;]+/gi, keepPrefix: true, alwaysValue: true },
  // the user and password in a URL
  { pattern: /(\b[a-z][\w+.-]*:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/gi, keepPrefix: true, alwaysValue: true },
  // keys of model providers and of GitHub and Slack
  { pattern: /\bsk-(?:ant-)?[\w-]{20,}/g },
  { pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,})/g },
  { pattern: /\bxox[abposr]-[\w-]{10,}/g },
  // AWS access key ids, long-term and temporary
  { pattern: /\b(?:AKIA|ASIA|AROA|AIDA)[A-Z0-9]{16}\b/g },
  // key = value pairs that name a secret, in INI, JSON or env form
  {
    pattern:
      /((?:secret|token|password|passwd|session|credential|api[_-]?key|access[_-]?key|private[_-]?key)[\w-]*["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,
    keepPrefix: true,
  },
  { pattern: /(\bbearer\s+)[\w.~+/=-]+/gi, keepPrefix: true },
  // Google OAuth access and refresh tokens
  { pattern: /\bya29\.[\w.-]+/g },
  { pattern: /\b1\/\/[\w-]{20,}/g },
  // JSON Web Tokens
  { pattern: /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g },
  // anything long that looks like base64 or hex key material
  { pattern: /[A-Za-z0-9+/]{40,}={0,2}/g, when: looksLikeKeyMaterial },
  { pattern: /\b[a-f0-9]{40,}\b/gi },
];

/** Removes what looks like a key, token or password from text that a credential command printed. */
export const redactSecrets = (text: string): string =>
  secretPatterns.reduce(
    (redacted, { pattern, keepPrefix, when, alwaysValue }) =>
      redacted.replace(pattern, (match: string, prefix?: unknown) => {
        if (when && !when(match)) {
          return match;
        }

        // After a name such as "token:", a plain word is prose ("tokens: Reauthentication failed"), not a value.
        if (keepPrefix && !alwaysValue && typeof prefix === "string") {
          const value = match.slice(prefix.length);

          if (!/\d/.test(value) && value.length < 24) {
            return match;
          }
        }

        return keepPrefix && typeof prefix === "string" ? `${prefix}[redacted]` : "[redacted]";
      }),
    text,
  );

/** The last lines of a command's stderr, which say why it failed, cut short and redacted. */
export const trimStderr = (text: string, { maxLines = 6, maxChars = 800 } = {}): string => {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");
  const kept = lines.slice(-maxLines).join("\n");
  const cut = kept.length > maxChars ? `…${kept.slice(-maxChars)}` : kept;

  return redactSecrets(cut);
};
