/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export type RawObject = Record<string, any>;

export type ChangeMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface KubeRequest {
  readonly method: ChangeMethod;
  readonly path: string;
  readonly query?: Record<string, string | number | boolean | undefined>;
  readonly body?: unknown;
  readonly contentType?: string;
  /** Describes the change in the `User-Agent` the cluster sees; see `x-freelens-change`. */
  readonly changeTag?: string;
}

/** The API of the cluster as the change pipeline uses it: the answer, or a `KubeRequestError`. */
export type KubeAccess = (request: KubeRequest) => Promise<RawObject | undefined>;

export class KubeRequestError extends Error {
  constructor(
    message: string,
    /** The HTTP status, when the API server answered. */
    readonly code?: number,
    /** The `reason` of the API server's Status: Conflict, Forbidden, Invalid, ... */
    readonly reason?: string,
  ) {
    super(message);
  }
}

/** The status code and message of whatever JsonApi or the API server threw. */
export const toKubeRequestError = (error: unknown): KubeRequestError => {
  if (error instanceof KubeRequestError) {
    return error;
  }

  if (error && typeof error === "object") {
    const record = error as RawObject;
    // JsonApiErrorParsed keeps the API server's Status private; its code and text are public.
    const code = typeof record.code === "number" ? record.code : undefined;
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof record.toString === "function" && record.toString !== Object.prototype.toString
          ? String(record.toString())
          : JSON.stringify(record);

    return new KubeRequestError(message, code, typeof record.reason === "string" ? record.reason : undefined);
  }

  return new KubeRequestError(String(error));
};

export const isNotFound = (error: unknown) => toKubeRequestError(error).code === 404;
