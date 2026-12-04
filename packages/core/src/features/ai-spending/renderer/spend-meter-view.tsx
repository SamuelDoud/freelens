/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import { chatWarnFraction, describeMeter, meterFraction } from "../common/accounting";
import styles from "./spend-meter-view.module.scss";

import type { AiMeter, AiWork } from "../common/accounting";
import type { AiSourceId } from "../common/sources";
import type { AiSpendingState } from "../common/state";

/** The meters of a source's runs, for chats or background work, fullest first. */
export const metersOf = (state: AiSpendingState, source: AiSourceId, work: AiWork): AiMeter[] => {
  const kind = state.sources.find((each) => each.id === source)?.kind;

  return state.meters
    .filter(
      (meter) =>
        (meter.source === source || (meter.source === undefined && meter.kind === kind)) &&
        (meter.work === work || meter.work === undefined),
    )
    .sort((left, right) => meterFraction(right) - meterFraction(left));
};

const levelOf = (fraction: number) => (fraction >= 1 ? "over" : fraction >= chatWarnFraction ? "warn" : "ok");

/**
 * How much of a limit is used: a bar and its figures for the fullest meter, every meter in the
 * tooltip. Without a limit, what was used.
 */
export const SpendMeter = ({
  meters,
  label,
  className,
  testId = "ai-spend-meter",
}: {
  meters: readonly AiMeter[];
  label?: string;
  className?: string;
  testId?: string;
}) => {
  const [fullest] = meters;

  if (!fullest) {
    return null;
  }

  const fraction = meterFraction(fullest);
  const level = levelOf(fraction);

  return (
    <span
      className={cssNames(styles.meter, styles[level], className)}
      title={meters.map((meter) => `${meter.note ? `${meter.note}. ` : ""}${describeMeter(meter)}`).join("\n")}
      data-testid={testId}
      data-level={level}
    >
      {label && <span className={styles.label}>{label}</span>}
      {fullest.limit !== null && (
        <span className={styles.bar}>
          <span className={styles.fill} style={{ width: `${Math.min(100, Math.round(fraction * 100))}%` }} />
        </span>
      )}
      <span className={styles.text}>{describeMeter(fullest)}</span>
    </span>
  );
};
