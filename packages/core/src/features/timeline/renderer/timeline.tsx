/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { reaction, runInAction } from "mobx";
import { observer } from "mobx-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { List } from "react-window";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import { DrawerTitle } from "../../../renderer/components/drawer";
import showDetailsInjectable from "../../../renderer/components/kube-detail-params/show-details.injectable";
import { objectPath, resolveResource } from "../../ai-chat/renderer/resources";
import { changesBeforeFirstProblem, condenseEntries } from "../common/condense";
import { describeObject, timeOf } from "../common/timeline-entry";
import { loadHelmRevisionDetail } from "./helm-release-detail";
import loadTimelineInjectable from "./load-timeline.injectable";
import styles from "./timeline.module.scss";
import timelineFocusInjectable, { timelineKey } from "./timeline-focus.injectable";
import timelineKubeInjectable from "./timeline-kube.injectable";
import timelineWindowInjectable, { timelineWindows } from "./timeline-window.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { IObservableValue } from "mobx";
import type { RowComponentProps } from "react-window";

import type { KubeApiResource } from "../../../common/rbac";
import type { ShowDetails } from "../../../renderer/components/kube-detail-params/show-details.injectable";
import type { TimelineKubeGet, TimelineResult } from "../common/collect";
import type { TimelineEntry, TimelineEntryKind, TimelineObjectRef } from "../common/timeline-entry";
import type { LoadTimeline } from "./load-timeline.injectable";
import type { TimelineFocus } from "./timeline-focus.injectable";
import type { TimelineWindowKey } from "./timeline-window.injectable";

interface Dependencies {
  readonly load: LoadTimeline;
  readonly get: TimelineKubeGet;
  readonly focus: IObservableValue<TimelineFocus | undefined>;
  readonly windowKey: IObservableValue<TimelineWindowKey>;
  readonly knownResources: () => readonly KubeApiResource[];
  readonly showDetails: ShowDetails;
}

const rowHeight = 26;
const detailLineHeight = 16;
const maxDetailLines = 24;
const maxListHeight = 440;

const kindIcons: Record<TimelineEntryKind, string> = {
  rollout: "publish",
  scale: "height",
  config: "settings",
  helm: "layers",
  change: "edit",
  restart: "replay",
  oom: "memory",
  event: "notifications",
  node: "dns",
  created: "add_circle_outline",
  deleted: "remove_circle_outline",
  other: "info_outline",
};

const relative = (time: number, now: number) => {
  const minutes = Math.round((now - time) / 60_000);

  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;

  return `${Math.round(minutes / 1440)}d`;
};

const clock = (time: number, withDate: boolean) =>
  new Date(time).toLocaleString(undefined, {
    ...(withDate ? { month: "short", day: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
  });

const shorten = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const detailLines = (text: string | undefined) => Math.min(maxDetailLines, (text ?? "").split("\n").length);

interface RowProps {
  readonly entries: readonly TimelineEntry[];
  readonly expanded: ReadonlySet<string>;
  readonly details: ReadonlyMap<string, string>;
  readonly toggle: (entry: TimelineEntry) => void;
  readonly linkOf: (object: TimelineObjectRef) => string | undefined;
  /** Whether an entry is about the object whose details show, which needs no name. */
  readonly isTarget: (object: TimelineObjectRef) => boolean;
  readonly showDetails: ShowDetails;
  readonly now: number;
  readonly withDate: boolean;
}

const detailOf = (entry: TimelineEntry, details: ReadonlyMap<string, string>) => details.get(entry.id) ?? entry.detail;

const TimelineRow = ({
  index,
  style,
  entries,
  expanded,
  details,
  toggle,
  linkOf,
  isTarget,
  showDetails,
  now,
  withDate,
}: RowComponentProps<RowProps>) => {
  const entry = entries[index];
  const time = timeOf(entry);
  const open = expanded.has(entry.id);
  const expandable = Boolean(entry.detail) || entry.kind === "helm";
  const link = linkOf(entry.object);

  return (
    <div style={style} className={styles.rowBox} data-testid="timeline-entry">
      <div
        className={cssNames(styles.row, styles[entry.severity], { [styles.expandable]: expandable })}
        onClick={expandable ? () => toggle(entry) : undefined}
        role={expandable ? "button" : undefined}
        aria-expanded={expandable ? open : undefined}
      >
        <span className={styles.time} title={new Date(time).toLocaleString()}>
          {clock(time, withDate)}
          <span className={styles.ago}>{relative(time, now)}</span>
        </span>
        <Icon small material={kindIcons[entry.kind]} className={styles.kindIcon} tooltip={entry.kind} />
        <span className={styles.summary} title={entry.summary}>
          {entry.summary}
          {entry.count && entry.count > 1 ? <span className={styles.count}>{` ×${entry.count}`}</span> : null}
        </span>
        {isTarget(entry.object) ? null : link ? (
          <a
            className={styles.object}
            title={describeObject(entry.object)}
            onClick={(event) => {
              event.stopPropagation();
              showDetails(link);
            }}
          >
            {entry.object.name}
          </a>
        ) : (
          <span className={styles.object} title={describeObject(entry.object)}>
            {entry.object.name}
          </span>
        )}
        {entry.actor && (
          <span className={styles.actor} title={entry.actor}>
            {entry.actor}
          </span>
        )}
        {entry.source === "server" && <Icon small material="cloud" tooltip="From the Freelens server's history" />}
        {expandable && <Icon small material={open ? "expand_less" : "expand_more"} />}
      </div>
      {open && <pre className={styles.detail}>{detailOf(entry, details) ?? "Loading…"}</pre>}
    </div>
  );
};

const describeSources = (result: TimelineResult) => {
  const read = result.sources.filter((source) => source.note).map((source) => `${source.name}: ${source.note}`);
  const failed = result.sources.filter((source) => source.error).map((source) => `${source.name} (${source.error})`);

  return { read: read.join(" · "), failed: failed.length ? `Not read: ${failed.join(", ")}` : "" };
};

export const NonInjectedTimeline = observer(
  ({ object, load, get, focus, windowKey, knownResources, showDetails }: Dependencies & { object: KubeObject }) => {
    // What was read is kept with the window it was read for, and shown only while that window is selected.
    const [answer, setAnswer] = useState<{ readonly window: string; readonly result: TimelineResult }>();
    const [failure, setFailure] = useState<{ readonly window: string; readonly message: string }>();
    const [loading, setLoading] = useState(true);
    const [until, setUntil] = useState<number>();
    const [refreshed, setRefreshed] = useState(0);
    const [kinds, setKinds] = useState<ReadonlySet<TimelineEntryKind>>(new Set());
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
    const [details, setDetails] = useState<ReadonlyMap<string, string>>(new Map());
    const root = useRef<HTMLDivElement>(null);
    // Scrolled to once loaded: before, the details above it are still laying out.
    const scrollPending = useRef(false);
    const helmAbort = useRef<AbortController>(undefined);
    const uid = object.getId();
    const key = timelineKey({ kind: object.kind, namespace: object.getNs(), name: object.getName() });
    const selected = windowKey.get();
    const span = timelineWindows[selected];
    const currentWindow = `${uid}:${span}:${until ?? ""}`;
    const result = answer?.window === currentWindow ? answer.result : undefined;
    const error = failure?.window === currentWindow ? failure.message : undefined;

    // "What changed before this" opens the timeline at a finding's time.
    useEffect(
      () =>
        reaction(
          () => focus.get(),
          (wanted) => {
            if (wanted?.key !== key) return;

            setUntil(wanted.until);
            runInAction(() => focus.set(undefined));
            scrollPending.current = true;
          },
          { fireImmediately: true },
        ),
      [key],
    );

    useEffect(() => {
      const abort = new AbortController();
      const end = until ?? Date.now();

      setLoading(true);
      load(
        { kind: object.kind, namespace: object.getNs(), name: object.getName() },
        { since: end - span, until: end },
        abort.signal,
      ).then(
        (loaded) => {
          // A window chosen since: its own answer is the one to show.
          if (abort.signal.aborted) return;

          setFailure(undefined);
          setAnswer({ window: currentWindow, result: loaded });
          setLoading(false);
        },
        (thrown) => {
          if (abort.signal.aborted) return;

          setFailure({ window: currentWindow, message: String(thrown?.message ?? thrown) });
          setLoading(false);
        },
      );

      return () => abort.abort();
    }, [uid, span, until, refreshed]);

    useEffect(() => () => helmAbort.current?.abort(), []);

    useEffect(() => {
      if (!result || !scrollPending.current) return;

      scrollPending.current = false;

      // Only in the drawer: under a list row, the row's room clips its details, and scrolling
      // inside it would hide the row's top.
      if (root.current?.closest(".Drawer")) {
        requestAnimationFrame(() => root.current?.scrollIntoView({ block: "start" }));
      }
    }, [result]);

    const condensed = useMemo(() => condenseEntries(result?.entries ?? []), [result]);
    const counts = useMemo(() => {
      const byKind = new Map<TimelineEntryKind, number>();

      for (const entry of condensed) byKind.set(entry.kind, (byKind.get(entry.kind) ?? 0) + 1);

      return byKind;
    }, [condensed]);
    const shown = useMemo(
      () => (kinds.size === 0 ? condensed : condensed.filter((entry) => kinds.has(entry.kind))),
      [condensed, kinds],
    );
    const firstProblem = useMemo(() => changesBeforeFirstProblem(condensed), [condensed]);

    const toggle = useCallback(
      (entry: TimelineEntry) => {
        setExpanded((current) => {
          const next = new Set(current);

          if (next.has(entry.id)) next.delete(entry.id);
          else next.add(entry.id);

          return next;
        });

        // A Helm release's payload is read and decoded only for the revision the user opens.
        if (entry.kind === "helm" && !details.has(entry.id)) {
          helmAbort.current ??= new AbortController();
          loadHelmRevisionDetail(get, entry, helmAbort.current.signal).then(
            (text) =>
              setDetails((current) =>
                new Map(current).set(
                  entry.id,
                  [entry.detail, text ?? "The release could not be read."].filter(Boolean).join("\n"),
                ),
              ),
            () => {},
          );
        }
      },
      [details, get],
    );

    const isTarget = useCallback(
      (ref: TimelineObjectRef) =>
        ref.uid ? ref.uid === uid : ref.kind === object.kind && ref.name === object.getName(),
      [uid],
    );
    const linkOf = useCallback(
      (ref: TimelineObjectRef) => {
        if (!ref.kind || ref.kind === "HelmRelease") return undefined;

        const resource = resolveResource(
          knownResources(),
          ref.kind,
          ref.apiVersion.includes("/") ? ref.apiVersion.split("/")[0] : undefined,
        );

        return resource ? objectPath(resource, ref.name, ref.namespace) : undefined;
      },
      [uid],
    );

    const now = Date.now();
    const rowProps = useMemo<RowProps>(
      () => ({
        entries: shown,
        expanded,
        details,
        toggle,
        linkOf,
        isTarget,
        showDetails,
        now,
        withDate: span > 24 * 3_600_000 || until !== undefined,
      }),
      [shown, expanded, details, toggle, linkOf, isTarget, span, until],
    );
    const heightOf = useCallback(
      (index: number) => {
        const entry = shown[index];

        return expanded.has(entry.id)
          ? rowHeight + 12 + detailLines(detailOf(entry, details) ?? "…") * detailLineHeight
          : rowHeight;
      },
      [shown, expanded, details],
    );
    const listHeight = Math.min(
      maxListHeight,
      shown.reduce((sum, _, index) => sum + heightOf(index), 0),
    );
    const sources = result ? describeSources(result) : undefined;

    return (
      <div className={styles.timeline} ref={root} data-testid="timeline">
        <DrawerTitle>Timeline</DrawerTitle>
        <div className={styles.toolbar}>
          <span className={styles.segmented} role="group" aria-label="Window">
            {(Object.keys(timelineWindows) as TimelineWindowKey[]).map((key) => (
              <button
                key={key}
                type="button"
                className={cssNames(styles.segment, { [styles.active]: key === selected })}
                onClick={() => runInAction(() => windowKey.set(key))}
                data-testid={`timeline-window-${key}`}
              >
                {key}
              </button>
            ))}
          </span>
          {until !== undefined && (
            <button type="button" className={styles.untilChip} onClick={() => setUntil(undefined)} title="Back to now">
              {`until ${clock(until, true)}`}
              <Icon small material="close" />
            </button>
          )}
          <Icon
            small
            material="refresh"
            tooltip="Refresh"
            onClick={() => setRefreshed((count) => count + 1)}
            data-testid="timeline-refresh"
          />
          {loading && <Spinner />}
        </div>
        {counts.size > 0 && (
          <div className={styles.kinds}>
            {[...counts].map(([kind, count]) => (
              <button
                key={kind}
                type="button"
                className={cssNames(styles.kindChip, { [styles.active]: kinds.has(kind) })}
                onClick={() =>
                  setKinds((current) => {
                    const next = new Set(current);

                    if (next.has(kind)) next.delete(kind);
                    else next.add(kind);

                    return next;
                  })
                }
                data-testid={`timeline-kind-${kind}`}
              >
                <Icon small material={kindIcons[kind]} />
                {kind}
                <span className={styles.count}>{count}</span>
              </button>
            ))}
          </div>
        )}
        {firstProblem && firstProblem.changes.length > 0 && (
          <p className={styles.insight} data-testid="timeline-insight">
            <Icon small material="tips_and_updates" />
            <span
              title={[firstProblem.problem, ...firstProblem.changes.map(({ entry }) => entry)]
                .map((entry) => entry.summary)
                .join("\n")}
            >
              <b>{shorten(firstProblem.problem.summary)}</b>
              {` at ${new Date(timeOf(firstProblem.problem)).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}, `}
              {firstProblem.changes.slice(0, 2).map(({ entry, minutesBefore }, index) => (
                <span key={entry.id}>
                  {`${index > 0 ? "; " : ""}${minutesBefore < 1 ? "less than a minute" : `${minutesBefore} min`} after `}
                  <b>{shorten(entry.summary, 70)}</b>
                </span>
              ))}
            </span>
          </p>
        )}
        {error && <p className={styles.error}>{error}</p>}
        {result && shown.length === 0 && !loading && (
          <p className={styles.muted}>{`Nothing changed and nothing went wrong in the last ${selected}.`}</p>
        )}
        {shown.length > 0 && (
          <List
            className={styles.list}
            style={{ height: listHeight }}
            rowComponent={TimelineRow}
            rowCount={shown.length}
            rowHeight={heightOf}
            rowProps={rowProps}
          />
        )}
        {sources && (
          <p className={styles.sources} data-testid="timeline-sources">
            {result?.historySince ? `History since ${new Date(result.historySince).toLocaleString()} · ` : ""}
            {sources.read}
            {sources.failed && <span className={styles.failed}>{` · ${sources.failed}`}</span>}
          </p>
        )}
      </div>
    );
  },
);

export const Timeline = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedTimeline, {
  getProps: (di, props) => ({
    ...props,
    load: di.inject(loadTimelineInjectable),
    get: di.inject(timelineKubeInjectable),
    focus: di.inject(timelineFocusInjectable),
    windowKey: di.inject(timelineWindowInjectable),
    knownResources: () => di.inject(hostedClusterInjectable)?.knownResources ?? [],
    showDetails: di.inject(showDetailsInjectable),
  }),
});
