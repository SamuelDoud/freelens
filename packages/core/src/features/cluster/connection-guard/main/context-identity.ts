/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash } from "node:crypto";
import { contextIdentityMaterial } from "../common/duplicate-connection";

import type { ContextSource } from "../common/duplicate-connection";

/** A short digest of the server and the user of a context, to see that neither was edited. */
export const contextIdentity = (source: ContextSource, contextName: string): string =>
  createHash("sha256").update(contextIdentityMaterial(source, contextName)).digest("hex").slice(0, 16);
