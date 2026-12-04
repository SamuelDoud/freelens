/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

const dockerHubHosts = new Set(["docker.io", "index.docker.io", "registry-1.docker.io"]);

export interface ImageReference {
  /** Registry and repository in one form whichever way the image was written: docker.io/library/nginx. */
  readonly name: string;
  readonly tag?: string;
  readonly digest?: string;
}

/** Reads an image as a pod template writes it, or a scanner reports it, to what two spellings of one image share. */
export const parseImageReference = (reference: string): ImageReference => {
  const [withoutDigest, digest] = reference.split("@");
  const lastSlash = withoutDigest.lastIndexOf("/");
  const colon = withoutDigest.indexOf(":", lastSlash + 1);
  const path = colon === -1 ? withoutDigest : withoutDigest.slice(0, colon);
  const tag = colon === -1 ? undefined : withoutDigest.slice(colon + 1);
  const segments = path.split("/");
  const hasRegistry = segments.length > 1 && /[.:]|^localhost$/.test(segments[0]);
  const registry = hasRegistry ? segments[0] : "docker.io";
  const repository = (hasRegistry ? segments.slice(1) : segments).join("/");
  const host = dockerHubHosts.has(registry) ? "docker.io" : registry;
  const official = host === "docker.io" && !repository.includes("/") ? `library/${repository}` : repository;

  return { name: `${host}/${official}`, tag: tag || undefined, digest: digest || undefined };
};

/** What identifies an image across templates and reports: its digest when it has one, else name and tag. */
export const imageKeyOf = ({ name, tag, digest }: ImageReference): string => digest ?? `${name}:${tag ?? "latest"}`;
