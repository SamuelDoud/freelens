/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** More objects than a cluster has of the kinds the preflight lists, by far: a bound so that a run cannot grow without one. */
export const maxListedObjects = 5_000;

export interface ListPage {
  readonly items?: readonly unknown[];
  readonly metadata?: { readonly continue?: string };
}

export interface ListedObjects<T = any> {
  readonly items: T[];
  /** More were there than the run reads */
  readonly truncated: boolean;
}

/** Reads pages until the list ends or `max` objects are read; says whether it left some unread. */
export const listAllPages = async <T = any>(
  readPage: (continueToken: string) => Promise<ListPage>,
  max = maxListedObjects,
): Promise<ListedObjects<T>> => {
  const items: T[] = [];
  let token = "";

  do {
    const page = await readPage(token);

    items.push(...((page.items ?? []) as T[]));
    token = page.metadata?.continue ?? "";
  } while (token && items.length < max);

  return { items: items.slice(0, max), truncated: items.length > max || token !== "" };
};

/** What the preflight tells when a list was cut. */
export const truncationNote = (what: string, read: number) =>
  `Read the first ${read.toLocaleString()} ${what}: the rest were not checked.`;
