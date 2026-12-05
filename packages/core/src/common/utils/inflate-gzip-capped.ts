/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * What a gzipped Helm release may unpack to. Releases that carry whole chart templates reach about
 * 10 MiB, so a smaller cap would refuse real ones.
 */
export const maxUnpackedReleaseBytes = 32 * 1024 * 1024;

export class TooLargeWhenUnpackedError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Too large when unpacked (over ${maxBytes} bytes)`);
    this.name = "TooLargeWhenUnpackedError";
  }
}

/**
 * Unpacks gzip into text and gives up as soon as the output passes `maxBytes`, so that a few
 * kilobytes that unpack to gigabytes cost a few chunks. Stops between chunks when `signal` aborts.
 */
export const inflateGzipCapped = async (
  bytes: Uint8Array,
  maxBytes: number,
  signal?: { readonly aborted: boolean },
): Promise<string> => {
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;

  // A failure of the writer, which includes the cancelled stream, shows up on the reader.
  void writer
    .write(bytes as never)
    .then(() => writer.close())
    .catch(() => {});

  try {
    for (;;) {
      if (signal?.aborted) {
        throw new DOMException("Unpacking was aborted", "AbortError");
      }

      const chunk = await reader.read();

      if (chunk.done) {
        break;
      }

      size += chunk.value.byteLength;

      if (size > maxBytes) {
        throw new TooLargeWhenUnpackedError(maxBytes);
      }

      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }

  return text + decoder.decode();
};
