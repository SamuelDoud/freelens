/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export const defaultChatTitle = "AI chat";

const autoTitleLength = 30;
const maxTitleLength = 60;

/** The first free name among "AI chat", "AI chat 2", "AI chat 3", ... for the chats open on a cluster. */
export function newChatTitle(taken: Iterable<string>) {
  const used = new Set(taken);

  if (!used.has(defaultChatTitle)) {
    return defaultChatTitle;
  }

  for (let number = 2; ; number += 1) {
    const title = `${defaultChatTitle} ${number}`;

    if (!used.has(title)) {
      return title;
    }
  }
}

/** A short title from the user's first message: about 30 characters, cut at a word boundary. */
export function titleFromMessage(message: string) {
  const text = message.replace(/\s+/g, " ").trim();

  if (text.length <= autoTitleLength) {
    return text;
  }

  const cut = text.slice(0, autoTitleLength + 1);
  const boundary = cut.lastIndexOf(" ");
  const words = boundary > 0 ? cut.slice(0, boundary) : text.slice(0, autoTitleLength);

  return `${words.replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/** A name the user typed, tidied; empty when there is none, which asks for the default. */
export function cleanChatTitle(title: string) {
  return title.replace(/\s+/g, " ").trim().slice(0, maxTitleLength).trim();
}
