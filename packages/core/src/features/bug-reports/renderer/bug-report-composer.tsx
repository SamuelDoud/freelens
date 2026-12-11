/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useRef, useState } from "react";
import { bugReportsUrl } from "../../../common/vars";
import { Checkbox } from "../../../renderer/components/checkbox";
import { Dialog } from "../../../renderer/components/dialog";
import { buildVersionInitializable } from "../../vars/build-version/common/token";
import { composeReportChannel, getCrashOfferChannel, sendReportChannel } from "../common/channels";
import { reportLimits } from "../common/report";
import styles from "./bug-report-composer.module.scss";
import composerStateInjectable from "./composer-state.injectable";

import type { RequestFromChannel } from "@freelensapp/messaging";

import type { IObservableValue } from "mobx";

import type { ComposedReport, ComposeOptions, CrashOffer, SendResult } from "../common/report";

interface Dependencies {
  state: IObservableValue<{ crashId?: string } | undefined>;
  requestFromChannel: RequestFromChannel;
  buildVersion: string;
}

export const previewDelayMs = 300;

const formatBytes = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const sameOptions = (a: ComposeOptions, b: ComposeOptions) => JSON.stringify(a) === JSON.stringify(b);

type Sending = { phase: "idle" } | { phase: "sending" } | { phase: "done"; result: SendResult };

const Composer = ({
  crashId,
  close,
  requestFromChannel,
  buildVersion,
}: {
  crashId?: string;
  close: () => void;
  requestFromChannel: RequestFromChannel;
  buildVersion: string;
}) => {
  const [description, setDescription] = useState("");
  const [email, setEmail] = useState("");
  const [includeLogs, setIncludeLogs] = useState(true);
  const [includeCrash, setIncludeCrash] = useState(Boolean(crashId));
  const [hideIdentifiers, setHideIdentifiers] = useState(true);
  const [crash, setCrash] = useState<CrashOffer | undefined>();
  const [preview, setPreview] = useState<{ options: ComposeOptions; report: ComposedReport } | undefined>();
  const [previewError, setPreviewError] = useState<string | undefined>();
  const [sending, setSending] = useState<Sending>({ phase: "idle" });
  const [copied, setCopied] = useState(false);
  const latestRequest = useRef(0);

  const options: ComposeOptions = { description, email, crashId, includeLogs, includeCrash, hideIdentifiers };

  useEffect(() => {
    if (crashId) {
      void requestFromChannel(getCrashOfferChannel, { crashId }).then(setCrash);
    }
  }, [crashId]);

  useEffect(() => {
    const request = ++latestRequest.current;
    const timer = setTimeout(() => {
      requestFromChannel(composeReportChannel, options).then(
        (report) => {
          if (request === latestRequest.current) {
            setPreview({ options, report });
            setPreviewError(undefined);
          }
        },
        (error) => {
          if (request === latestRequest.current) {
            setPreviewError(String(error));
          }
        },
      );
    }, previewDelayMs);

    return () => clearTimeout(timer);
  }, [description, email, includeLogs, includeCrash, hideIdentifiers]);

  const current = preview && sameOptions(preview.options, options) ? preview.report : undefined;
  const needsDescription = !(crashId && includeCrash) && description.trim() === "";
  const canSend = Boolean(current) && !needsDescription && sending.phase !== "sending";
  const sent = sending.phase === "done" && sending.result.ok ? sending.result : undefined;
  const failed = sending.phase === "done" && !sending.result.ok ? sending.result : undefined;

  const send = async () => {
    if (!current) {
      return;
    }
    setSending({ phase: "sending" });
    setSending({ phase: "done", result: await requestFromChannel(sendReportChannel, { id: current.id }) });
  };

  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => setCopied(true));

  const webForm = `${bugReportsUrl}?${new URLSearchParams({ description, version: buildVersion }).toString()}`;

  if (sent) {
    return (
      <div className={styles.composer} data-testid="bug-report-sent">
        <h5>Report sent</h5>
        <p>
          Thank you. Reference <code data-testid="bug-report-reference">{sent.reference}</code>
          {email.trim() ? ": a reply goes to the email you gave." : "."}
        </p>
        <div className={styles.actions}>
          <Button outlined label={copied ? "Copied" : "Copy reference"} onClick={() => copy(sent.reference)} />
          <Button primary label="Close" onClick={close} />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.composer} data-testid="bug-report-composer">
      <h5>Report a bug</h5>
      {crashId && (
        <Checkbox
          label={crash ? `Attach the crash: ${crash.title}` : "Attach the crash"}
          value={includeCrash}
          onChange={setIncludeCrash}
        />
      )}
      <label className={styles.label} htmlFor="bug-report-description">
        What happened?
      </label>
      <textarea
        id="bug-report-description"
        className={styles.field}
        rows={5}
        maxLength={reportLimits.descriptionBytes}
        value={description}
        placeholder={
          crashId && includeCrash ? "Optional: what you were doing" : "What you did, what you expected, what you saw"
        }
        onChange={(event) => setDescription(event.target.value)}
        data-testid="bug-report-description"
        autoFocus
      />
      <label className={styles.label} htmlFor="bug-report-email">
        Email <span className="text-secondary">(optional, only if you want a reply)</span>
      </label>
      <input
        id="bug-report-email"
        className={styles.field}
        type="email"
        maxLength={reportLimits.emailLength}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        data-testid="bug-report-email"
      />
      <div className={styles.toggles}>
        <Checkbox label="Log lines" value={includeLogs} onChange={setIncludeLogs} />
        <Checkbox label="Hide cluster names and hosts" value={hideIdentifiers} onChange={setHideIdentifiers} />
      </div>
      <div className={styles.previewHeader}>
        <span>
          {current ? (
            <>
              Sent to <code>{current.endpoint}</code>, exactly as below; nothing else is sent.
            </>
          ) : (
            "Preparing the preview…"
          )}
        </span>
        {current && (
          <span className="text-secondary" data-testid="bug-report-size">
            {formatBytes(current.bytes)}
          </span>
        )}
      </div>
      <pre className={styles.preview} data-testid="bug-report-preview">
        {previewError ?? current?.text ?? preview?.report.text ?? ""}
      </pre>
      {current && (
        <p className="text-secondary" data-testid="bug-report-redaction">
          {`Hidden: ${plural(current.counts.secrets, "secret", "secrets")}, ${plural(current.counts.identifiers, "name", "names")}`}
          {current.counts.truncatedLines
            ? `; ${plural(current.counts.truncatedLines, "log line", "log lines")} left out to fit`
            : ""}
        </p>
      )}
      {failed && (
        <div className={styles.error} data-testid="bug-report-error">
          <p>Not sent: {failed.error}</p>
          <div className={styles.actions}>
            {current && (
              <Button outlined label={copied ? "Copied" : "Copy report"} onClick={() => copy(current.text)} />
            )}
            <a href={webForm} target="_blank" rel="noreferrer">
              Open the web form
            </a>
          </div>
        </div>
      )}
      <div className={styles.actions}>
        <Button plain label="Cancel" onClick={close} />
        <Button
          primary
          label={sending.phase === "sending" ? "Sending…" : failed ? "Retry" : "Send"}
          disabled={!canSend}
          onClick={() => void send()}
          data-testid="bug-report-send"
        />
      </div>
    </div>
  );
};

const NonInjectedBugReportComposer = observer(({ state, requestFromChannel, buildVersion }: Dependencies) => {
  const current = state.get();
  const close = () => runInAction(() => state.set(undefined));

  return (
    <Dialog isOpen={Boolean(current)} close={close} className={styles.dialog} data-testid="bug-report-dialog">
      {current && (
        <Composer
          key={current.crashId ?? "bug"}
          crashId={current.crashId}
          close={close}
          requestFromChannel={requestFromChannel}
          buildVersion={buildVersion}
        />
      )}
    </Dialog>
  );
});

export const BugReportComposer = withInjectables<Dependencies>(NonInjectedBugReportComposer, {
  getProps: (di) => ({
    state: di.inject(composerStateInjectable),
    requestFromChannel: di.inject(requestFromChannelInjectionToken),
    buildVersion: di.inject(buildVersionInitializable.stateToken),
  }),
});
