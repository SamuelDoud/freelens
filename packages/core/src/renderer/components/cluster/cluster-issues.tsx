/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { Spinner } from "@freelensapp/spinner";
import { cssNames, prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { computed, observableRef } from "mobx";
import { observer } from "mobx-react";
import React from "react";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import activeThemeInjectable from "../../themes/active.injectable";
import { ReactiveDuration } from "../duration/reactive-duration";
import { getEventCount, getEventLastSeen, getEventLastSeenTime } from "../events/event-occurrence";
import { getInvolvedObjectKey } from "../events/store";
import eventStoreInjectable from "../events/store.injectable";
import kubeSelectedUrlParamInjectable from "../kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../kube-detail-params/toggle-details.injectable";
import { SubHeader } from "../layout/sub-header";
import nodeStoreInjectable from "../nodes/store.injectable";
import { Table, TableCell, TableHead, TableRow } from "../table";
import { WithTooltip } from "../with-tooltip";
import styles from "./cluster-issues.module.scss";

import type { IComputedValue } from "mobx";

import type { ApiManager } from "../../../common/k8s-api/api-manager";
import type { ClusterContext } from "../../cluster-frame-context/cluster-frame-context";
import type { PageParam } from "../../navigation/page-param";
import type { LensTheme } from "../../themes/lens-theme";
import type { EventStore } from "../events/store";
import type { ToggleKubeDetailsPane } from "../kube-detail-params/toggle-details.injectable";
import type { NodeStore } from "../nodes/store";

export interface ClusterIssuesProps {
  className?: string;
}

interface Warning {
  getId: () => string;
  getName: () => string;
  kind: string;
  reason: string;
  message: string | undefined;
  count?: number;
  lastSeen?: string;
  lastSeenMs: number;
  selfLink: string;
}

/**
 * The first warning of every id: what `find` by id gives for each of them.
 */
export function indexFirstWarningById<T extends { getId: () => string }>(warnings: readonly T[]): Map<string, T> {
  const byId = new Map<string, T>();

  for (const warning of warnings) {
    const id = warning.getId();

    if (!byId.has(id)) {
      byId.set(id, warning);
    }
  }

  return byId;
}

enum sortBy {
  reason = "reason",
  object = "object",
  count = "count",
  lastSeen = "last-seen",
}

function toTimeMs(time: string | undefined): number {
  const ms = time ? Date.parse(time) : Number.NaN;

  return Number.isNaN(ms) ? 0 : ms;
}

interface Dependencies {
  activeTheme: IComputedValue<LensTheme>;
  nodeStore: NodeStore;
  eventStore: EventStore;
  apiManager: ApiManager;
  context: ClusterContext;
  kubeSelectedUrlParam: PageParam<string>;
  toggleKubeDetailsPane: ToggleKubeDetailsPane;
}

@observer
class NonInjectedClusterIssues extends React.Component<ClusterIssuesProps & Dependencies> {
  // mobx-react 9 forbids reading this.props inside a derivation. getTableRow is
  // invoked from the Table/virtual-list row renderer — a derivation other than this
  // component's own render — so it (and the warnings getter it calls) reads props
  // from this observable snapshot, refreshed on every update, instead of this.props.
  @observableRef private accessor observableProps: Readonly<ClusterIssuesProps & Dependencies>;

  private eventsLoad: AbortController | undefined;

  constructor(props: ClusterIssuesProps & Dependencies) {
    super(props);
    this.observableProps = props;
  }

  componentDidMount() {
    this.loadEventsOfAllNamespaces();
  }

  componentDidUpdate() {
    this.observableProps = this.props;
    this.loadEventsOfAllNamespaces();
  }

  componentWillUnmount() {
    this.eventsLoad?.abort();
    this.eventsLoad = undefined;
  }

  /**
   * The issues are those of all namespaces, but the overview loads the events of the selected ones only. Once those
   * are loaded, loads the events of all namespaces, unless all of them are selected.
   */
  private loadEventsOfAllNamespaces() {
    const { context, eventStore } = this.props;

    if (this.eventsLoad || !eventStore.isLoaded) {
      return;
    }

    this.eventsLoad = new AbortController();

    const { allNamespaces } = context;
    const selectedNamespaces = new Set(context.contextNamespaces);

    if (allNamespaces.every((namespace) => selectedNamespaces.has(namespace))) {
      return;
    }

    // A failure leaves the issues of the selected namespaces on the page
    void eventStore.loadAll({
      namespaces: allNamespaces,
      reqInit: { signal: this.eventsLoad.signal },
      keepOnFailure: true,
    });
  }

  // Computed, so that the rows of the table share one list: each of them is
  // its own observer and used to build the whole list again for itself.
  @computed get warnings(): Warning[] {
    const { nodeStore, eventStore, apiManager } = this.observableProps;

    return [
      ...nodeStore.items.flatMap((node) =>
        node.getWarningConditions().map(({ type, reason, message, lastTransitionTime }) => ({
          selfLink: node.selfLink,
          getId: () => `${node.getId()}/${type}`,
          getName: () => node.getName(),
          kind: node.kind,
          reason: reason || type,
          message,
          lastSeen: lastTransitionTime,
          lastSeenMs: toTimeMs(lastTransitionTime),
        })),
      ),
      ...eventStore.getWarnings().map((warning) => ({
        getId: () => getInvolvedObjectKey(warning),
        getName: () => warning.involvedObject.name,
        kind: warning.involvedObject.kind,
        reason: warning.reason ?? "",
        message: warning.message,
        count: getEventCount(warning),
        lastSeen: getEventLastSeen(warning),
        lastSeenMs: getEventLastSeenTime(warning),
        selfLink: apiManager.lookupApiLink(warning.involvedObject, warning),
      })),
    ];
  }

  @computed private get warningsById(): Map<string, Warning> {
    return indexFirstWarningById(this.warnings);
  }

  getTableRow = (uid: string) => {
    // Called from the Table/virtual-list row renderer (a foreign derivation), so read
    // props from the observable snapshot instead of this.props (mobx-react 9).
    const { kubeSelectedUrlParam, toggleKubeDetailsPane: toggleDetails } = this.observableProps;
    const warning = this.warningsById.get(uid);

    if (!warning) {
      return undefined;
    }

    const { getId, getName, reason, message, kind, count, lastSeen, selfLink } = warning;

    return (
      <TableRow
        key={getId()}
        sortItem={warning}
        selected={selfLink === kubeSelectedUrlParam.get()}
        onClick={prevDefault(() => toggleDetails(selfLink))}
      >
        <TableCell className={cssNames(styles.TableCell, styles.reason)}>
          <WithTooltip>{reason}</WithTooltip>
        </TableCell>
        <TableCell className={cssNames(styles.TableCell, styles.message)}>
          <WithTooltip>{message ?? "<unknown>"}</WithTooltip>
        </TableCell>
        <TableCell className={cssNames(styles.TableCell, styles.object)}>
          <WithTooltip>{`${kind}: ${getName()}`}</WithTooltip>
        </TableCell>
        <TableCell className={cssNames(styles.TableCell, styles.count)}>{count}</TableCell>
        <TableCell className={cssNames(styles.TableCell, styles.lastSeen)}>
          <WithTooltip tooltip={lastSeen ? new Date(lastSeen) : undefined}>
            <ReactiveDuration timestamp={lastSeen} />
          </WithTooltip>
        </TableCell>
      </TableRow>
    );
  };

  renderContent() {
    const { warnings } = this;

    if (!this.props.eventStore.isLoaded) {
      return <Spinner center />;
    }

    if (!warnings.length) {
      return (
        <div
          className={cssNames(styles.noIssues, "flex flex-col grow shrink-0 basis-0 gap-2 items-center justify-start")}
        >
          <Icon className={styles.Icon} material="check" big sticker />
          <p className={styles.title}>No issues found</p>
          <p>Everything is fine in the Cluster</p>
        </div>
      );
    }

    return (
      <>
        <SubHeader className={styles.SubHeader}>
          <Icon material="error_outline" />
          {` Warnings: ${warnings.length}`}
        </SubHeader>
        <Table
          tableId="cluster_issues"
          items={warnings}
          virtual
          selectable
          sortable={{
            [sortBy.reason]: (warning) => warning.reason,
            [sortBy.object]: (warning) => `${warning.kind}: ${warning.getName()}`,
            [sortBy.count]: (warning) => warning.count ?? 0,
            [sortBy.lastSeen]: (warning) => -warning.lastSeenMs,
          }}
          sortByDefault={{ sortBy: sortBy.lastSeen, orderBy: "asc" }}
          sortSyncWithUrl={false}
          getTableRow={this.getTableRow}
          className={cssNames("grow shrink-0 basis-0", this.props.activeTheme.get().type)}
        >
          <TableHead nowrap>
            <TableCell className={cssNames(styles.TableCell, styles.reason)} sortBy={sortBy.reason}>
              Reason
            </TableCell>
            <TableCell className={cssNames(styles.TableCell, styles.message)}>Message</TableCell>
            <TableCell className={cssNames(styles.TableCell, styles.object)} sortBy={sortBy.object}>
              Involved Object
            </TableCell>
            <TableCell className={cssNames(styles.TableCell, styles.count)} sortBy={sortBy.count}>
              Count
            </TableCell>
            <TableCell className={cssNames(styles.TableCell, styles.lastSeen)} sortBy={sortBy.lastSeen}>
              Last Seen
            </TableCell>
          </TableHead>
        </Table>
      </>
    );
  }

  render() {
    return (
      <div className={cssNames(styles.ClusterIssues, "flex flex-col", this.props.className)}>
        {this.renderContent()}
      </div>
    );
  }
}

export const ClusterIssues = withInjectables<Dependencies, ClusterIssuesProps>(NonInjectedClusterIssues, {
  getProps: (di, props) => ({
    ...props,
    activeTheme: di.inject(activeThemeInjectable),
    apiManager: di.inject(apiManagerInjectable),
    context: di.inject(clusterFrameContextForNamespacedResourcesInjectable),
    eventStore: di.inject(eventStoreInjectable),
    nodeStore: di.inject(nodeStoreInjectable),
    kubeSelectedUrlParam: di.inject(kubeSelectedUrlParamInjectable),
    toggleKubeDetailsPane: di.inject(toggleKubeDetailsPaneInjectable),
  }),
});
