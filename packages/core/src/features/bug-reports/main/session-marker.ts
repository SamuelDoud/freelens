/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** What the marker of a session holds */
export interface SessionRecord {
  readonly version: string;
  readonly pid: number;
  readonly startedAt: number;
}

export interface PreviousSession extends SessionRecord {
  /** Electron wrote a crash dump during it: the process crashed rather than being killed */
  readonly native: boolean;
}

export interface SessionMarkerDependencies {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  removeSync(): void;
  /** Whether a crash dump was written after this time; only names and times are read */
  crashDumpSince(time: number): Promise<boolean>;
  now(): number;
}

const isSessionRecord = (value: unknown): value is SessionRecord =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as SessionRecord).version === "string" &&
  typeof (value as SessionRecord).pid === "number" &&
  typeof (value as SessionRecord).startedAt === "number";

/**
 * A file that exists while Freelens runs. Found at start, it tells that the previous session did
 * not end by quitting: it crashed or was killed.
 */
export class SessionMarker {
  private ended = false;
  /** The session before this one, when it did not end by quitting; known once `begin` is done */
  previous: Promise<PreviousSession | undefined> = Promise.resolve(undefined);

  constructor(private readonly dependencies: SessionMarkerDependencies) {}

  begin(version: string, pid: number): Promise<PreviousSession | undefined> {
    this.previous = this.replace(version, pid).catch(() => undefined);

    return this.previous;
  }

  private async replace(version: string, pid: number): Promise<PreviousSession | undefined> {
    let previous: SessionRecord | undefined;

    try {
      const parsed: unknown = JSON.parse((await this.dependencies.read()) ?? "null");

      previous = isSessionRecord(parsed) ? parsed : undefined;
    } catch {
      previous = undefined;
    }

    const current: SessionRecord = { version, pid, startedAt: this.dependencies.now() };

    await this.dependencies.write(JSON.stringify(current));

    if (!previous || previous.pid === pid) {
      return undefined;
    }

    return { ...previous, native: await this.dependencies.crashDumpSince(previous.startedAt).catch(() => false) };
  }

  end(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;

    try {
      this.dependencies.removeSync();
    } catch {
      // Quitting goes on; the next start then offers a report it did not need to
    }
  }
}
