/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** What the marker of a session holds */
export interface SessionRecord {
  readonly pid: number;
  readonly startedAt: number;
}

export interface PreviousSession extends SessionRecord {
  /**
   * Electron wrote a crash dump during it after `since`: the process crashed rather than being
   * killed. The dumps of the session's other processes that crashed are older than their record.
   */
  crashedSince(since: number): Promise<boolean>;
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

  begin(pid: number): Promise<PreviousSession | undefined> {
    this.previous = this.replace(pid).catch(() => undefined);

    return this.previous;
  }

  private async replace(pid: number): Promise<PreviousSession | undefined> {
    let previous: SessionRecord | undefined;

    try {
      const parsed: unknown = JSON.parse((await this.dependencies.read()) ?? "null");

      previous = isSessionRecord(parsed) ? parsed : undefined;
    } catch {
      previous = undefined;
    }

    const current: SessionRecord = { pid, startedAt: this.dependencies.now() };

    await this.dependencies.write(JSON.stringify(current));

    if (!previous || previous.pid === pid) {
      return undefined;
    }

    const { startedAt } = previous;

    return {
      ...previous,
      crashedSince: (since) => this.dependencies.crashDumpSince(Math.max(startedAt, since)).catch(() => false),
    };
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
