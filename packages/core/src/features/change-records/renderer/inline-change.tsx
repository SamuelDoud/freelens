/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { action, observable, runInAction } from "mobx";
import { observer } from "mobx-react";
import { ChangePreview } from "./change-preview";
import styles from "./change-records.module.scss";

import type { ChangePipeline, ChangeRequest, ChangeRunResult, PreparedChange } from "./change-pipeline";

const prepareDelayMs = 300;

/**
 * A change whose dialog is its confirmation, like the scale dialog: the dialog shows the dry run of
 * what the user is choosing as they choose it, and its button makes exactly that change. When the
 * object changed in the meantime, the dialog shows the change on top of what is there now and the
 * user presses the button again.
 */
export class InlineChange {
  private readonly preparedBox = observable.box<PreparedChange | undefined>(undefined, { deep: false });
  private readonly state = observable.object({
    preparing: false,
    committing: false,
    error: undefined as string | undefined,
  });
  private request?: ChangeRequest;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;

  /** The pipeline is resolved when a change is first tried: a dialog renders without a cluster in tests. */
  constructor(private readonly getPipeline: () => ChangePipeline) {}

  private get pipeline() {
    return this.getPipeline();
  }

  get error() {
    return this.state.error;
  }

  get prepared() {
    return this.preparedBox.get();
  }

  get preparing() {
    return this.state.preparing;
  }

  get committing() {
    return this.state.committing;
  }

  /** Whether the button makes the change despite a lock or a conflict the preview shows. */
  get needsSay() {
    const prepared = this.preparedBox.get();

    return Boolean(prepared && (prepared.locks.length > 0 || prepared.conflict));
  }

  get denied() {
    return this.preparedBox.get()?.dryRun.result === "denied";
  }

  /** The change the user is choosing now, or none when they chose to change nothing. */
  readonly set = action((request: ChangeRequest | undefined) => {
    clearTimeout(this.timer);
    this.request = request;
    this.generation++;
    this.preparedBox.set(undefined);
    this.state.error = undefined;
    this.state.preparing = Boolean(request);

    if (request) {
      const generation = this.generation;

      this.timer = setTimeout(
        () =>
          void this.prepare(request, generation).catch((error) => {
            if (generation === this.generation) {
              runInAction(() => {
                this.state.error = String(error instanceof Error ? error.message : error);
              });
            }
          }),
        prepareDelayMs,
      );
    }
  });

  private async prepare(request: ChangeRequest, generation: number, previous?: PreparedChange) {
    try {
      const prepared = await this.pipeline.prepare(request, previous);

      if (generation === this.generation) {
        runInAction(() => {
          this.preparedBox.set(prepared);
        });
      }

      return prepared;
    } finally {
      if (generation === this.generation) {
        runInAction(() => {
          this.state.preparing = false;
        });
      }
    }
  }

  /**
   * Makes the change that the preview shows. Resolves with the result, or undefined when the object
   * changed since: the preview then shows the change again, on top of the new version.
   */
  async commit(): Promise<ChangeRunResult | undefined> {
    const request = this.request;

    if (!request) {
      return undefined;
    }

    clearTimeout(this.timer);
    runInAction(() => {
      this.state.committing = true;
    });

    try {
      let prepared = this.preparedBox.get() ?? (await this.prepare(request, this.generation));

      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await this.pipeline.commit(prepared);

        if (!result.conflict) {
          return result;
        }

        prepared = await this.prepare(
          { ...request, seenResourceVersion: prepared.resourceVersion },
          this.generation,
          prepared,
        );

        // The object changed in a way the user has to see: the dialog shows it, and they decide again.
        if (prepared.conflict || prepared.locks.length > 0) {
          return undefined;
        }
      }

      return undefined;
    } finally {
      runInAction(() => {
        this.state.committing = false;
      });
    }
  }

  /** Forgets the change: the dialog closed. Choosing in a dialog is not a change, so nothing is recorded. */
  cancel() {
    this.set(undefined);
  }
}

/** The preview of an inline change, below the dialog's own controls. */
export const InlineChangePreview = observer(({ change }: { change: InlineChange }) => {
  if (change.prepared) {
    return <ChangePreview prepared={change.prepared} />;
  }

  if (change.error) {
    return <div className={styles.muted}>Could not try the change: {change.error}</div>;
  }

  return change.preparing ? <div className={styles.muted}>Trying the change in a dry run…</div> : null;
});
