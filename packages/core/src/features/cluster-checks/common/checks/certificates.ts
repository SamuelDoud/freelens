/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { certificateNotAfter } from "./certificate-expiry";
import { raw } from "./shared";

import type { CheckDefinition } from "../finding";

const day = 24 * 60 * 60 * 1000;
const soonDays = 14;

const decode = (value: string | undefined): string => {
  try {
    return value ? globalThis.atob(value) : "";
  } catch {
    return "";
  }
};

export const certificateChecks: CheckDefinition[] = [
  {
    id: "tls-certificate-expiry",
    title: "TLS certificate expired or expiring",
    severity: "warning",
    remedy:
      "The certificate of a kubernetes.io/tls Secret has expired, or expires within two weeks: clients refuse the connection once it has. Renew it, or check why its issuer (cert-manager, say) did not.",
    run: ({ secrets, now }, finding) =>
      secrets.flatMap((secret) => {
        if ((raw(secret) as { type?: string }).type !== "kubernetes.io/tls") {
          return [];
        }

        const notAfter = certificateNotAfter(decode((raw(secret) as any).data?.["tls.crt"]));

        if (!notAfter) {
          return [];
        }

        const days = Math.floor((notAfter.getTime() - now) / day);
        const date = notAfter.toISOString().slice(0, 10);

        if (days < 0) {
          return [finding(secret, `Expired on ${date}`, "critical")];
        }

        return days < soonDays ? [finding(secret, `Expires on ${date}, in ${days} days`)] : [];
      }),
  },
];
