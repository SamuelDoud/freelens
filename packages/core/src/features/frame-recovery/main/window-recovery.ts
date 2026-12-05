/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export const maxReloadsAfterCrash = 3;
export const crashWindowMs = 5 * 60 * 1000;
export const unresponsiveAfterMs = 30 * 1000;

export interface RenderProcessGoneDetails {
  reason: string;
  exitCode: number;
}

export interface WindowRecoveryDependencies {
  readonly reload: () => void;
  readonly quit: () => void;
  readonly now: () => number;
  /** Where the window was when it went wrong, for the log */
  readonly describeContext: () => string;
  readonly logError: (message: string) => void;
  readonly logWarn: (message: string) => void;
  readonly askAfterRepeatedCrash: () => Promise<"reload" | "quit">;
  readonly askWhileUnresponsive: () => Promise<"wait" | "reload">;
}

/**
 * Keeps the main window usable when its renderer process dies or hangs. Connections live in the
 * main process, so a reload loses nothing but the page. A window that keeps crashing is not
 * reloaded forever: the user decides.
 */
export class WindowRecovery {
  private readonly crashes: number[] = [];
  private unresponsiveTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly dependencies: WindowRecoveryDependencies) {}

  onRenderProcessGone({ reason, exitCode }: RenderProcessGoneDetails): void {
    const { logError, describeContext } = this.dependencies;

    logError(`The window's renderer process is gone: reason=${reason} exitCode=${exitCode} at ${describeContext()}`);
    this.cancelUnresponsive();

    if (reason === "clean-exit" || this.closed) {
      return;
    }

    const now = this.dependencies.now();

    this.crashes.push(now);

    while (this.crashes.length > 0 && now - this.crashes[0] > crashWindowMs) {
      this.crashes.shift();
    }

    if (this.crashes.length <= maxReloadsAfterCrash) {
      this.reload();
      return;
    }

    void this.dependencies.askAfterRepeatedCrash().then((choice) => {
      if (this.closed) {
        return;
      }

      if (choice === "quit") {
        this.dependencies.quit();
      } else {
        this.crashes.length = 0;
        this.reload();
      }
    });
  }

  onUnresponsive(): void {
    if (this.closed) {
      return;
    }

    this.dependencies.logWarn(`The window stopped responding at ${this.dependencies.describeContext()}`);
    this.armUnresponsive();
  }

  onResponsive(): void {
    this.cancelUnresponsive();
  }

  close(): void {
    this.closed = true;
    this.cancelUnresponsive();
  }

  private armUnresponsive(): void {
    this.cancelUnresponsive();

    this.unresponsiveTimer = setTimeout(() => {
      this.unresponsiveTimer = undefined;

      void this.dependencies.askWhileUnresponsive().then((choice) => {
        if (this.closed) {
          return;
        }

        if (choice === "reload") {
          this.reload();
        } else {
          this.armUnresponsive();
        }
      });
    }, unresponsiveAfterMs);
  }

  private cancelUnresponsive(): void {
    clearTimeout(this.unresponsiveTimer);
    this.unresponsiveTimer = undefined;
  }

  private reload(): void {
    try {
      this.dependencies.reload();
    } catch (error) {
      this.dependencies.logError(`Could not reload the window: ${error}`);
    }
  }
}
