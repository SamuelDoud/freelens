/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { showErrorNotificationInjectable, showShortInfoNotificationInjectable } from "@freelensapp/notifications";
import { Spinner } from "@freelensapp/spinner";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useMemo, useState } from "react";
import { MonacoEditor } from "../../../renderer/components/monaco-editor";
import { parseCustomChecks } from "../common/custom/parse-custom-checks";
import checkDraftInjectable from "./check-draft.injectable";
import styles from "./cluster-checks.module.scss";
import customChecksInjectable from "./custom-checks.injectable";
import testCheckInjectable from "./test-check.injectable";

import type { IObservableValue } from "mobx";

import type { CheckTestReport } from "../common/describe-check-test";
import type { CheckDraft } from "./check-draft.injectable";
import type { CustomChecks } from "./custom-checks.injectable";
import type { TestCheck } from "./test-check.injectable";

/** How long the editor waits after a keystroke before it tests the check. */
const testDelayMs = 700;
const findingsShown = 20;

interface Dependencies {
  readonly draft: IObservableValue<CheckDraft | undefined>;
  readonly customChecks: CustomChecks;
  readonly testCheck: TestCheck;
  readonly showError: (message: string) => void;
  readonly showInfo: (message: string) => void;
}

const TestReport = ({ report, testing }: { report?: CheckTestReport; testing: boolean }) => {
  if (!report) {
    return testing ? <Spinner /> : null;
  }

  if (report.problems.length) {
    return (
      <div className={styles.report} data-testid="check-editor-problems">
        <p className={styles.critical}>
          <Icon material="error" small /> Not valid yet
        </p>
        <ul>
          {report.problems.map((problem) => (
            <li key={problem}>
              <pre>{problem}</pre>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className={styles.report} data-testid="check-editor-report">
      {report.checks.map((check) => {
        const findings = report.findings.filter((finding) => finding.checkId === check.id);
        const stats = report.stats.get(check.id);

        return (
          <div key={check.id}>
            <p>
              <Icon material="check" small />
              {` ${check.spec?.name}: valid. Over ${report.objectCounts.get(check.id) ?? 0} objects it finds ${findings.length}.`}
              {testing && " Testing again…"}
            </p>
            <ul>
              {findings.slice(0, findingsShown).map((finding, index) => (
                <li key={`${finding.uid}-${index}`}>
                  <span className={styles.objectKind}>{finding.kind} </span>
                  {finding.namespace ? `${finding.namespace}/` : ""}
                  {finding.name}: {finding.message}
                </li>
              ))}
              {findings.length > findingsShown && <li>{`and ${findings.length - findingsShown} more`}</li>}
            </ul>
            {stats?.stopped ? (
              <p className={styles.warning}>
                <Icon material="warning_amber" small />
                {` The check ${stats.stopped}. Narrow what it reads, or make its expressions cheaper.`}
              </p>
            ) : null}
            {stats?.errorCount ? (
              <>
                <p className={styles.warning}>
                  <Icon material="warning_amber" small />
                  {` It could not evaluate ${stats.errorCount} objects: guard fields that may be absent with has() or .?`}
                </p>
                <ul>
                  {stats.errors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

const NonInjectedCheckEditor = observer(({ draft, customChecks, testCheck, showError, showInfo }: Dependencies) => {
  const current = draft.get();
  const [text, setText] = useState(current?.text ?? "");
  const [report, setReport] = useState<CheckTestReport>();
  const [testing, setTesting] = useState(false);
  const [namespace, setNamespace] = useState(
    current?.source?.type === "cluster" ? current.source.namespace : "default",
  );
  const [busy, setBusy] = useState(false);
  // Compiles every expression, so not on each render, such as one for a report arriving.
  const parsed = useMemo(() => parseCustomChecks(text), [text]);

  // A new draft, from the AI say, replaces what the editor shows.
  useEffect(() => {
    setText(current?.text ?? "");
    // The report of the text before is not the report of this one.
    setReport(undefined);
  }, [current]);

  useEffect(() => {
    let cancelled = false;

    // Nothing to test while the editor is closed.
    if (!current) {
      return;
    }
    const timer = setTimeout(async () => {
      setTesting(true);

      try {
        const result = await testCheck(text);

        if (!cancelled) setReport(result);
      } finally {
        if (!cancelled) setTesting(false);
      }
    }, testDelayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [text, current]);

  if (!current) {
    return null;
  }

  const valid = parsed.problems.length === 0 && (report?.problems.length ?? 0) === 0;
  const name = parsed.checks[0]?.name ?? "check";
  const close = () => runInAction(() => draft.set(undefined));
  const act = async (what: () => Promise<string>) => {
    setBusy(true);

    try {
      showInfo(await what());
      close();
    } catch (error) {
      showError(`Could not save the check: ${String(error instanceof Error ? error.message : error)}`);
    } finally {
      setBusy(false);
    }
  };
  const heading =
    current.source?.type === "local"
      ? `Edit ${current.source.file}`
      : current.source?.type === "cluster"
        ? `Edit the shared ${current.source.namespace}/${current.source.name}`
        : current.origin === "ai"
          ? "A check the AI wrote: review it before saving"
          : "New check";

  return (
    <section className={styles.editor} data-testid="check-editor">
      <div className={styles.editorHeader}>
        <Icon material={current.origin === "ai" ? "smart_toy" : "edit_note"} />
        <span className={styles.groupTitle}>{heading}</span>
      </div>
      <div className={styles.editorBody}>
        <MonacoEditor
          id="cluster-check-editor"
          className={styles.monaco}
          language="yaml"
          value={text}
          onChange={setText}
        />
        <TestReport report={report} testing={testing} />
      </div>
      <div className={styles.editorActions}>
        <Button
          primary
          label={current.source?.type === "local" ? "Save" : "Save to my checks"}
          disabled={!valid || busy}
          onClick={() =>
            act(async () => {
              const file = await customChecks.saveLocal(
                text,
                name,
                current.source?.type === "local" ? current.source.file : undefined,
              );

              return `Saved as ${file} in your checks folder`;
            })
          }
          data-testid="check-editor-save"
        />
        <span className={styles.shareInCluster}>
          <Button
            label="Share in cluster"
            disabled={!valid || busy || !namespace}
            onClick={() =>
              act(async () => {
                await customChecks.shareInCluster(text, name, namespace);

                return `Shared as the ConfigMap ${namespace}/freelens-check-${name}: everyone who opens this cluster in Freelens runs it`;
              })
            }
            data-testid="check-editor-share"
          />
          {" in namespace "}
          <input
            className={styles.namespaceInput}
            value={namespace}
            onChange={(event) => setNamespace(event.target.value.trim())}
            aria-label="Namespace to share the check in"
          />
        </span>
        <Button plain label="Cancel" onClick={close} />
      </div>
    </section>
  );
});

export const CheckEditor = withInjectables<Dependencies>(NonInjectedCheckEditor, {
  getProps: (di, props) => ({
    ...props,
    draft: di.inject(checkDraftInjectable),
    customChecks: di.inject(customChecksInjectable),
    testCheck: di.inject(testCheckInjectable),
    showError: di.inject(showErrorNotificationInjectable),
    showInfo: di.inject(showShortInfoNotificationInjectable),
  }),
});
