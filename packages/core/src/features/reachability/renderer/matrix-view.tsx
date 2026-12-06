/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import styles from "./reachability.module.scss";

import type { Matrix } from "../common/flows";

interface MatrixViewProps {
  readonly matrix: Matrix;
  readonly onPick: (from: string, to: string) => void;
}

const cellTitles = {
  all: "allowed",
  some: "allowed on some of its ports",
  none: "denied",
} as const;

// The namespace is in the title: names of pods with it do not fit a column.
const short = (pod: string) => pod.slice(pod.indexOf("/") + 1);

/** Rows are sources, columns destinations; a cell opens the full answer for that pair. */
export const MatrixView = ({ matrix, onPick }: MatrixViewProps) => (
  <div className={styles.matrixScroll}>
    <div className={styles.legend}>
      <span className={cssNames(styles.cell, styles.all)}>
        <button type="button" tabIndex={-1} />
      </span>
      allowed
      <span className={cssNames(styles.cell, styles.some)}>
        <button type="button" tabIndex={-1} />
      </span>
      on some of the destination's ports
      <span className={cssNames(styles.cell, styles.none)}>
        <button type="button" tabIndex={-1} />
      </span>
      denied. Select a cell for the answer.
    </div>
    <table className={styles.matrix} data-testid="reachability-matrix">
      <thead>
        <tr>
          <th className={styles.corner}>from ↓ to →</th>
          {matrix.pods.map((pod) => (
            <th key={pod} className={styles.columnHead} title={pod}>
              <span>{short(pod)}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {matrix.pods.map((from, row) => (
          <tr key={from}>
            <th className={styles.rowHead} title={from}>
              {short(from)}
            </th>
            {matrix.cells[row].map((state, column) => {
              const to = matrix.pods[column];

              return (
                <td key={to} className={cssNames(styles.cell, styles[state])}>
                  <button
                    type="button"
                    title={`${from} → ${to}: ${cellTitles[state]}`}
                    aria-label={`${from} to ${to}: ${cellTitles[state]}`}
                    onClick={() => onPick(from, to)}
                  />
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
