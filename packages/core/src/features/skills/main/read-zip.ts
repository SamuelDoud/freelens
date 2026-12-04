/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  readonly path: string;
  readonly data: Buffer;
}

export interface ZipLimits {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
}

const endOfCentralDirectory = 0x06054b50;
const centralDirectoryHeader = 0x02014b50;
const localFileHeader = 0x04034b50;

/**
 * The files of a zip archive: stored or deflated entries, no encryption, no zip64. Enough for a
 * skill folder zipped by any common tool; the limits keep a hostile archive from filling memory.
 */
export function readZip(archive: Buffer, limits: ZipLimits): ZipEntry[] {
  let end = -1;

  // The end record is in the last 64 KiB and 22 bytes: its comment can be up to 64 KiB long.
  for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 22 - 0xffff); offset -= 1) {
    if (archive.readUInt32LE(offset) === endOfCentralDirectory) {
      end = offset;
      break;
    }
  }

  if (end < 0) {
    throw new Error("This is not a zip archive.");
  }

  const count = archive.readUInt16LE(end + 10);
  let offset = archive.readUInt32LE(end + 16);
  const entries: ZipEntry[] = [];
  let total = 0;

  if (count > limits.maxEntries) {
    throw new Error(`The archive has more than ${limits.maxEntries} files.`);
  }

  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(offset) !== centralDirectoryHeader) {
      throw new Error("The archive is damaged.");
    }

    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const size = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const path = archive.toString("utf8", offset + 46, offset + 46 + nameLength);

    offset += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith("/")) {
      continue;
    }

    if (flags & 1) {
      throw new Error("Encrypted archives are not supported.");
    }

    total += size;

    if (total > limits.maxTotalBytes) {
      throw new Error(`The archive holds more than ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MiB.`);
    }

    if (archive.readUInt32LE(localOffset) !== localFileHeader) {
      throw new Error("The archive is damaged.");
    }

    const dataStart =
      localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
    const raw = archive.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;

    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      data = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    } else {
      throw new Error(`The archive uses a compression method that is not supported (${method}).`);
    }

    entries.push({ path, data });
  }

  return entries;
}
