/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import openLinkInBrowserInjectable from "../../../common/utils/open-link-in-browser.injectable";
import styles from "./cluster-checks.module.scss";
import vulnerabilityRowsInjectable from "./vulnerability-rows.injectable";

import type { OpenLinkInBrowser } from "../../../common/utils/open-link-in-browser.injectable";
import type { ImageRow } from "../common/vulnerabilities/image-rows";
import type { VulnerabilityRows } from "./vulnerability-rows.injectable";

export const scannerInstallDocs = "https://aquasecurity.github.io/trivy-operator/latest/getting-started/installation/";

/** How many images show before "Show all". */
const shownImages = 50;

interface Dependencies {
  readonly vulnerabilities: VulnerabilityRows;
  readonly openLink: OpenLinkInBrowser;
}

const ImageDetails = ({ row }: { row: ImageRow }) => (
  <div className={styles.remedy} data-testid="vulnerability-image-details">
    <p>
      {row.digest ? `${row.digest}. ` : ""}
      {`Found: ${row.counts.critical} critical, ${row.counts.high} high, ${row.counts.medium} medium, ${row.counts.low} low. Scanned ${row.scannedAt ?? "at an unknown time"}.`}
    </p>
    {row.top.length > 0 && (
      <>
        <p className={styles.groupTitle}>Top fixable vulnerabilities</p>
        {row.top.map((vulnerability) => (
          <p key={vulnerability.id}>
            <span className={styles[vulnerability.severity === "critical" ? "critical" : "warning"]}>
              {vulnerability.severity}
            </span>{" "}
            {`${vulnerability.id} in ${vulnerability.package} ${vulnerability.installedVersion}: upgrade to ${vulnerability.fixedVersion}`}
          </p>
        ))}
      </>
    )}
    <p className={styles.groupTitle}>{`Used by ${row.workloads.length} workloads`}</p>
    <p>
      {row.workloads.slice(0, 30).join(", ")}
      {row.workloads.length > 30 ? ` and ${row.workloads.length - 30} more` : ""}
    </p>
  </div>
);

const NonInjectedVulnerabilitiesView = observer(({ vulnerabilities, openLink }: Dependencies) => {
  const [expanded, setExpanded] = useState<string>();
  const [showAll, setShowAll] = useState(false);

  useEffect(() => vulnerabilities.start(), []);

  const rows = vulnerabilities.rows.get();
  const shown = showAll ? rows : rows.slice(0, shownImages);

  if (vulnerabilities.hasScanner.get() === undefined || !vulnerabilities.isLoaded.get()) {
    return <Spinner center />;
  }

  if (vulnerabilities.hasScanner.get() === false) {
    return (
      <div className={styles.empty} data-testid="vulnerabilities-no-scanner">
        <Icon material="shield" big sticker />
        <p className={styles.emptyTitle}>No vulnerability scanner found in this cluster</p>
        <p>
          Freelens does not scan images itself. It reads the reports of a scanner running in the cluster, the Trivy
          Operator today, and ranks the images by what has a fix.
        </p>
        <p>
          <a
            href={scannerInstallDocs}
            onClick={prevDefault(() => void openLink(scannerInstallDocs))}
            data-testid="vulnerabilities-install-docs"
          >
            How to install the Trivy Operator
          </a>
        </p>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className={styles.empty} data-testid="vulnerabilities-no-reports">
        <Icon material="shield" big sticker />
        <p className={styles.emptyTitle}>No scan reports yet</p>
        <p>The scanner is installed, but has produced no vulnerability reports.</p>
      </div>
    );
  }

  const { ms, reportsRead } = vulnerabilities.lastUpdate.get();

  return (
    <div className={styles.page} data-testid="cluster-vulnerabilities">
      <div className={styles.settingsRow}>
        <span
          className={styles.groupTitle}
        >{`${rows.length} images, most fixable critical and high vulnerabilities first`}</span>
        <span
          className={styles.note}
          title={`The last update read ${reportsRead} changed reports in ${ms.toFixed(1)} ms`}
        >
          One entry per image digest, however many pods run it.
        </span>
      </div>
      <section className={styles.group}>
        {shown.map((row) => (
          <div key={row.key} data-testid="vulnerability-image">
            <div
              className={styles.vulnerabilityRow}
              onClick={prevDefault(() => setExpanded(expanded === row.key ? undefined : row.key))}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => event.key === "Enter" && setExpanded(expanded === row.key ? undefined : row.key)}
            >
              <span className={styles.object} title={row.digest ?? row.image}>
                <Icon material={expanded === row.key ? "expand_more" : "chevron_right"} small /> {row.image}
              </span>
              <span className={styles.critical}>{`${row.fixable.critical} critical fixable`}</span>
              <span className={styles.warning}>{`${row.fixable.high} high fixable`}</span>
              <span className={styles.note}>{`${row.workloads.length} workloads`}</span>
            </div>
            {expanded === row.key && <ImageDetails row={row} />}
          </div>
        ))}
        {rows.length > shown.length && (
          <div className={styles.more}>
            <button type="button" className={styles.linkButton} onClick={() => setShowAll(true)}>
              {`Show all ${rows.length}`}
            </button>
          </div>
        )}
      </section>
    </div>
  );
});

export const VulnerabilitiesView = withInjectables<Dependencies>(NonInjectedVulnerabilitiesView, {
  getProps: (di, props) => ({
    ...props,
    vulnerabilities: di.inject(vulnerabilityRowsInjectable),
    openLink: di.inject(openLinkInBrowserInjectable),
  }),
});
