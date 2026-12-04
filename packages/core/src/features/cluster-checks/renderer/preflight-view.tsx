/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { cssNames, prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { Fragment, useEffect, useState } from "react";
import openLinkInBrowserInjectable from "../../../common/utils/open-link-in-browser.injectable";
import toggleKubeDetailsPaneInjectable from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import { checkSeverities } from "../common/finding";
import { formatMinorVersion, parseMinorVersion } from "../common/preflight/kubernetes-version";
import { preflightChecks } from "../common/preflight/preflight-checks";
import styles from "./cluster-checks.module.scss";
import explainFindingInjectable from "./explain-finding.injectable";
import preflightInjectable, { suggestedTarget } from "./preflight.injectable";

import type { OpenLinkInBrowser } from "../../../common/utils/open-link-in-browser.injectable";
import type { ToggleKubeDetailsPane } from "../../../renderer/components/kube-detail-params/toggle-details.injectable";
import type { CheckSeverity, Finding } from "../common/finding";
import type { ExplainFinding } from "./explain-finding.injectable";
import type { Preflight } from "./preflight.injectable";

interface Dependencies {
  readonly preflight: Preflight;
  readonly explain: ExplainFinding;
  readonly toggleDetails: ToggleKubeDetailsPane;
  readonly openLink: OpenLinkInBrowser;
}

const severityIcon: Record<CheckSeverity, string> = { critical: "error", warning: "warning_amber", info: "info" };

/** The links in a message open in the browser rather than in the window. */
const Linkified = ({ text, openLink }: { text: string; openLink: OpenLinkInBrowser }) => (
  <>
    {text.split(/(https?:\/\/\S+)/).map((part, index) =>
      /^https?:\/\//.test(part) ? (
        <a
          key={index}
          href={part}
          onClick={prevDefault((event) => {
            event.stopPropagation();
            void openLink(part);
          })}
        >
          {part}
        </a>
      ) : (
        <Fragment key={index}>{part}</Fragment>
      ),
    )}
  </>
);

const PreflightFindings = observer(
  ({ findings, dependencies }: { findings: readonly Finding[]; dependencies: Dependencies }) => {
    const { explain, toggleDetails, openLink } = dependencies;
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const byCheck = new Map<string, Finding[]>();

    for (const finding of findings) {
      const group = byCheck.get(finding.checkId);

      if (group) group.push(finding);
      else byCheck.set(finding.checkId, [finding]);
    }

    return (
      <>
        {preflightChecks
          .filter((check) => byCheck.has(check.id))
          .map((check) => {
            const group = byCheck.get(check.id) ?? [];
            const isOpen = (check.severity !== "info") !== open.has(check.id);
            const toggle = () => {
              const next = new Set(open);

              if (next.has(check.id)) next.delete(check.id);
              else next.add(check.id);

              setOpen(next);
            };

            return (
              <section key={check.id} className={styles.group} data-testid={`preflight-${check.id}`}>
                <div className={styles.groupHeaderRow}>
                  <button type="button" className={styles.groupHeader} onClick={toggle} aria-expanded={isOpen}>
                    <Icon material={isOpen ? "expand_more" : "chevron_right"} small />
                    <Icon material={severityIcon[group[0].severity]} className={styles[group[0].severity]} small />
                    <span className={styles.groupTitle}>{check.title}</span>
                    <Icon material="info_outline" small className={styles.remedyIcon} tooltip={check.remedy} />
                    <span className={styles.count}>{group.length}</span>
                  </button>
                </div>
                {isOpen &&
                  group.map((finding, index) => (
                    <div
                      key={`${finding.uid}-${index}`}
                      className={styles.finding}
                      onClick={prevDefault(() => finding.selfLink && toggleDetails(finding.selfLink))}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) =>
                        event.key === "Enter" && finding.selfLink && toggleDetails(finding.selfLink)
                      }
                    >
                      <span
                        className={styles.object}
                        title={`${finding.kind} ${finding.namespace ?? ""}/${finding.name}`}
                      >
                        <span className={styles.objectKind}>{finding.kind} </span>
                        {finding.namespace ? `${finding.namespace}/` : ""}
                        {finding.name}
                      </span>
                      <span className={styles.message}>
                        <Linkified text={finding.message} openLink={openLink} />
                      </span>
                      <span className={styles.findingActions}>
                        <Icon
                          material="smart_toy"
                          small
                          tooltip="Explain with AI"
                          onClick={prevDefault(() => void explain(finding))}
                          data-testid="preflight-finding-explain"
                        />
                      </span>
                    </div>
                  ))}
              </section>
            );
          })}
      </>
    );
  },
);

const NonInjectedPreflightView = observer((dependencies: Dependencies) => {
  const { preflight } = dependencies;
  const result = preflight.result.get();
  const [target, setTarget] = useState("");
  const parsed = parseMinorVersion(target);

  useEffect(() => {
    void preflight
      .detectClusterVersion()
      .then((version) => setTarget((current) => current || suggestedTarget(version)));

    return () => preflight.cancel();
  }, []);

  const counts = Object.fromEntries(
    checkSeverities.map((severity) => [
      severity,
      result.findings.filter((finding) => finding.severity === severity).length,
    ]),
  ) as Record<CheckSeverity, number>;

  return (
    <div className={styles.page} data-testid="cluster-preflight">
      <div className={styles.settingsRow}>
        <span className={styles.groupTitle}>Upgrade preflight</span>
        <span className={styles.note}>
          {result.clusterVersion
            ? `The cluster runs Kubernetes ${formatMinorVersion(result.clusterVersion)}.`
            : "Pick the Kubernetes version you plan to upgrade to."}
        </span>
      </div>
      <div className={styles.summary}>
        <label htmlFor="preflight-target">Upgrade to</label>
        <input
          id="preflight-target"
          className={styles.namespaceInput}
          value={target}
          placeholder="1.31"
          onChange={(event) => setTarget(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && parsed && void preflight.run(parsed)}
          data-testid="preflight-target"
        />
        {result.status === "running" ? (
          <Button plain label="Cancel" onClick={() => preflight.cancel()} data-testid="preflight-cancel" />
        ) : (
          <Button
            primary
            label="Run preflight"
            disabled={!parsed}
            onClick={() => parsed && void preflight.run(parsed)}
            data-testid="preflight-run"
          />
        )}
        {result.status === "running" && (
          <span className={styles.note}>
            <Spinner /> {result.step}
          </span>
        )}
        {result.status === "done" &&
          checkSeverities.map((severity) => (
            <span key={severity} className={styles.chip}>
              <Icon material={severityIcon[severity]} className={styles[severity]} small />
              {`${counts[severity]} ${severity}`}
            </span>
          ))}
      </div>
      {result.notes.map((note) => (
        <p key={note} className={cssNames(styles.note, styles.preflightNote)}>
          {note}
        </p>
      ))}
      {result.status === "idle" && (
        <div className={styles.empty}>
          <Icon material="fact_check" big sticker />
          <p className={styles.emptyTitle}>See what an upgrade would break</p>
          <p>
            It reads what the cluster already tells Freelens: objects and Helm releases that use API versions the target
            removes, node versions, webhooks and budgets that block a drain, and the add-ons to verify. Nothing is
            changed.
          </p>
        </div>
      )}
      {result.status === "done" && result.findings.length === 0 && (
        <div className={styles.empty} data-testid="preflight-clean">
          <Icon material="check" big sticker />
          <p className={styles.emptyTitle}>{`Nothing found that blocks ${formatMinorVersion(result.target!)}`}</p>
          <p>Notes above say what could not be checked.</p>
        </div>
      )}
      <PreflightFindings findings={result.findings} dependencies={dependencies} />
    </div>
  );
});

export const PreflightView = withInjectables<Dependencies>(NonInjectedPreflightView, {
  getProps: (di, props) => ({
    ...props,
    preflight: di.inject(preflightInjectable),
    explain: di.inject(explainFindingInjectable),
    toggleDetails: di.inject(toggleKubeDetailsPaneInjectable),
    openLink: di.inject(openLinkInBrowserInjectable),
  }),
});
