/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** How many cloud calls one read may make; what it could not read for want of calls is counted. */
export class CallBudget {
  private skipped = 0;

  constructor(private left: number) {}

  take(): boolean {
    if (this.left <= 0) {
      this.skipped += 1;

      return false;
    }

    this.left -= 1;

    return true;
  }

  get remaining() {
    return this.left;
  }

  get notRead() {
    return this.skipped;
  }
}

/**
 * At most `concurrency` calls at a time and one start every `intervalMs`, per cluster: the describe
 * calls are free, but the cloud throttles an account that sends too many.
 */
export class CallLimiter {
  private running = 0;
  private lastStart = 0;
  private readonly queue: (() => void)[] = [];

  constructor(
    private readonly concurrency: number,
    private readonly intervalMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async run<Result>(call: () => Promise<Result>): Promise<Result> {
    await this.slot();

    try {
      return await call();
    } finally {
      this.running -= 1;
      this.next();
    }
  }

  private slot() {
    return new Promise<void>((resolve) => {
      this.queue.push(resolve);
      this.next();
    });
  }

  private next() {
    if (!this.queue.length || this.running >= this.concurrency) return;

    const wait = this.lastStart + this.intervalMs - this.now();

    if (wait > 0) {
      setTimeout(() => this.next(), wait);

      return;
    }

    const start = this.queue.shift();

    if (start) {
      this.running += 1;
      this.lastStart = this.now();
      start();
    }
  }
}
