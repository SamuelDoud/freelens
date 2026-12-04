/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** How often the skills folder is looked at: an edit outside Freelens applies within this. */
export const skillsPollIntervalMs = 2000;

/**
 * Tells when the skills folder changed, by polling its signature (names, sizes and times) rather
 * than with native file watching: the folder may be a Git checkout on a network share, where
 * native watchers miss changes, and on macOS a stale share aborts a native watcher's process.
 */
export class SkillsFolderWatcher {
  private timer?: ReturnType<typeof setInterval>;
  private last?: string;
  private checking = false;

  constructor(
    private readonly signature: () => Promise<string>,
    private readonly onChange: () => void,
    private readonly intervalMs = skillsPollIntervalMs,
  ) {}

  start() {
    this.timer ??= setInterval(() => void this.check(), this.intervalMs);
    void this.check();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Forgets the folder's state, for another folder: its first look counts as no change. */
  reset() {
    this.last = undefined;
  }

  async check(): Promise<void> {
    // A slow share must not pile up walks of the folder.
    if (this.checking) return;

    this.checking = true;

    try {
      const signature = await this.signature();

      if (this.last !== undefined && signature !== this.last) {
        this.onChange();
      }

      this.last = signature;
    } catch {
      // An unreachable share is retried at the next interval.
    } finally {
      this.checking = false;
    }
  }
}
