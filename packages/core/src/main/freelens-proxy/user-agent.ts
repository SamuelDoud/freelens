/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import packageJson from "../../../package.json";

/**
 * The `User-Agent` Freelens sends to the cluster. For a write without a
 * `fieldManager`, the API server names the field manager after the part of it
 * before the first `/`, so the fields the UI sets belong to `Freelens`.
 */
export const freelensUserAgent = `Freelens/${packageJson.version}`;

/**
 * Every browser sends a `User-Agent` that starts with this, and the renderer
 * cannot set its own: `User-Agent` is a forbidden header name in Chromium.
 */
const browserUserAgentPrefix = "Mozilla/";

/**
 * The `User-Agent` to forward to the cluster for one a client sent. The
 * renderer's, which is the browser's, becomes Freelens'. kubectl, helm and
 * main reach the cluster through the same proxy, and keep their own: helm
 * sends no `fieldManager` either, and its fields must stay `Helm`'s.
 */
export function userAgentForCluster(userAgent: string, changeTag?: string): string {
  const forwarded = userAgent.startsWith(browserUserAgentPrefix) ? freelensUserAgent : userAgent;
  const tag = changeTag === undefined ? "" : sanitizeChangeTag(changeTag);

  return tag ? `${forwarded} (${tag})` : forwarded;
}

/**
 * The request header in which the renderer describes the change a write belongs to, such as
 * `via=agent; agent=claude; record=<id>`. The renderer cannot set `User-Agent`, so the proxy moves
 * this into it, where a cluster's audit log shows it next to the request, and drops the header.
 */
export const changeTagHeader = "x-freelens-change";

/** Only what a comment of a `User-Agent` may hold, and not much of it. */
export function sanitizeChangeTag(tag: string): string {
  return tag
    .replace(/[^A-Za-z0-9 ;=._:@/+-]+/g, "")
    .trim()
    .slice(0, 200);
}
