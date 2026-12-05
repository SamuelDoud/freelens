/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export const heartbeatIntervalMs = 5_000;
export const warnAfterMs = 10_000;
export const unresponsiveAfterMs = 30_000;
/** A tick this much later than it should be means the machine slept or the process was stopped */
export const lateTickMs = 10_000;

export interface HeartbeatFrame {
  readonly frameId: number;
  readonly processId: number;
}

export interface FrameHeartbeatDependencies {
  /** The frames the window has told the main process about, by cluster */
  readonly getFrames: () => Iterable<[string, HeartbeatFrame]>;
  /** Asks every frame to answer with the sequence number */
  readonly ping: (seq: number) => void;
  /** Whether the window is shown: a window nobody looks at is throttled, and its frames answer late */
  readonly isWindowVisible: () => boolean;
  readonly now: () => number;
  readonly warn: (clusterId: string, silentMs: number) => void;
  readonly unresponsive: (clusterId: string, since: number) => void;
  readonly responsive: (clusterId: string) => void;
}

interface Watched {
  readonly key: string;
  lastPong: number;
  warned: boolean;
  flagged: boolean;
}

/**
 * Notices a cluster frame whose main thread is busy for so long that it does not answer pings. A
 * hidden frame in a busy loop is not reported by Electron, which only notices a window that has input
 * waiting. A frame is judged only after it has answered once and while the window is shown, and a
 * long gap between ticks, such as a sleep of the machine, starts everyone's count again.
 */
export class FrameHeartbeat {
  private seq = 0;
  private lastTick: number | undefined;
  private readonly watched = new Map<string, Watched>();

  constructor(private readonly dependencies: FrameHeartbeatDependencies) {}

  tick(): void {
    const now = this.dependencies.now();

    if (this.lastTick !== undefined && now - this.lastTick > heartbeatIntervalMs + lateTickMs) {
      this.restartCounts();
    }

    this.lastTick = now;
    this.dependencies.ping(++this.seq);
    this.forgetGoneFrames();

    if (!this.dependencies.isWindowVisible()) {
      return;
    }

    for (const [clusterId, frame] of this.watched) {
      const silent = now - frame.lastPong;

      if (silent >= unresponsiveAfterMs) {
        if (!frame.flagged) {
          frame.flagged = true;
          this.dependencies.unresponsive(clusterId, frame.lastPong);
        }
      } else if (silent >= warnAfterMs && !frame.warned) {
        frame.warned = true;
        this.dependencies.warn(clusterId, silent);
      }
    }
  }

  /** A cluster frame answered. The frame it came from has to be the one the window has now. */
  onPong(clusterId: string): void {
    const frame = this.currentFrameKey(clusterId);

    if (frame === undefined) {
      return;
    }

    const known = this.watched.get(clusterId);

    if (!known || known.key !== frame) {
      this.watched.set(clusterId, { key: frame, lastPong: this.dependencies.now(), warned: false, flagged: false });

      return;
    }

    known.lastPong = this.dependencies.now();
    known.warned = false;

    if (known.flagged) {
      known.flagged = false;
      this.dependencies.responsive(clusterId);
    }
  }

  /** Starts every count again, for the machine waking up */
  restartCounts(): void {
    const now = this.dependencies.now();

    for (const frame of this.watched.values()) {
      frame.lastPong = now;
      frame.warned = false;
    }
  }

  private currentFrameKey(clusterId: string): string | undefined {
    for (const [id, { frameId, processId }] of this.dependencies.getFrames()) {
      if (id === clusterId) {
        return `${processId}:${frameId}`;
      }
    }

    return undefined;
  }

  private forgetGoneFrames(): void {
    for (const [clusterId, frame] of this.watched) {
      if (this.currentFrameKey(clusterId) !== frame.key) {
        this.watched.delete(clusterId);

        if (frame.flagged) {
          this.dependencies.responsive(clusterId);
        }
      }
    }
  }
}
