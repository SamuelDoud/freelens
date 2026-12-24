/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import "./events.scss";

import { Icon } from "@freelensapp/icon";
import { Link } from "@freelensapp/routing";
import { cssNames, stopPropagation } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { orderBy } from "es-toolkit/compat";
import { computed, observable, observableRef } from "mobx";
import { observer } from "mobx-react";
import React from "react";
import navigateToEventsInjectable from "../../../common/front-end-routing/routes/cluster/events/navigate-to-events.injectable";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import { ReactiveDuration } from "../duration/reactive-duration";
import getDetailsUrlInjectable from "../kube-detail-params/get-details-url.injectable";
import { KubeObjectListLayout } from "../kube-object-list-layout";
import { TabLayout } from "../layout/tab-layout-2";
import { NamespaceSelectBadge } from "../namespaces/namespace-select-badge";
import { WithTooltip } from "../with-tooltip";
import { maxEvents, maxEventsPerObject } from "./cap-events";
import { getEventCount, getEventLastSeen, getEventLastSeenTime } from "./event-occurrence";
import eventStoreInjectable from "./store.injectable";

import type { KubeEventApi } from "@freelensapp/kube-api";
import type { KubeEvent, KubeEventData } from "@freelensapp/kube-object";
import type { IClassName } from "@freelensapp/utilities";

import type { ApiManager } from "../../../common/k8s-api/api-manager";
import type { SearchField } from "../../../features/advanced-search/common/conditions";
import type { HeaderCustomizer, ListLayoutItemsFilter } from "../item-object-list";
import type { GetDetailsUrl } from "../kube-detail-params/get-details-url.injectable";
import type { KubeObjectListLayoutProps } from "../kube-object-list-layout";
import type { TableSortCallbacks, TableSortParams } from "../table";
import type { EventStore } from "./store";

enum columnId {
  reason = "reason",
  message = "message",
  namespace = "namespace",
  object = "object",
  type = "type",
  count = "count",
  source = "source",
  lastSeen = "last-seen",
}

export interface EventsProps extends Partial<KubeObjectListLayoutProps<KubeEvent, KubeEventApi, KubeEventData>> {
  className?: IClassName;
  compact?: boolean;
  compactLimit?: number;
  filterItems?: ListLayoutItemsFilter<KubeEvent>[];
}

const defaultProps: Partial<EventsProps> = {
  compactLimit: 10,
};

interface Dependencies {
  navigateToEvents: () => void;
  eventStore: EventStore;
  apiManager: ApiManager;
  getDetailsUrl: GetDetailsUrl;
}

/** What the event store leaves out, see `capEvents`. */
const eventLimitsText = `The latest ${maxEventsPerObject} events of each object, up to ${maxEvents} in all. The details of an object show all of its events.`;

const parseTime = (timestamp: string | undefined) => (timestamp ? new Date(timestamp).getTime() : undefined);

const eventSearchFields: SearchField<KubeEvent>[] = [
  { id: "type", title: "Type", kind: "text", getValues: (event) => event.type },
  { id: "reason", title: "Reason", kind: "text", getValues: (event) => event.reason },
  { id: "message", title: "Message", kind: "text", getValues: (event) => event.message },
  {
    id: "involvedObject",
    title: "Involved object (Kind/name)",
    kind: "text",
    getValues: (event) => `${event.involvedObject.kind}/${event.involvedObject.name}`,
  },
  { id: "source", title: "Source", kind: "text", getValues: (event) => event.getSource() },
  {
    id: "lastSeen",
    title: "Last seen",
    kind: "time",
    getTime: (event) => parseTime(event.lastTimestamp ?? event.eventTime),
  },
];

@observer
class NonInjectedEvents extends React.Component<Dependencies & EventsProps> {
  static defaultProps = defaultProps as object;

  // mobx-react 9 forbids reading this.props inside a derivation. customizeHeader,
  // getItems and the renderTableContents closure are invoked from the
  // KubeObjectListLayout/Table render (a foreign derivation), so they (and the
  // items/visibleItems getters they call) read props from this observable
  // snapshot, refreshed on every update, instead of this.props.
  @observableRef private accessor observableProps: Readonly<Dependencies & EventsProps>;

  readonly sorting = observable.object<TableSortParams>({
    sortBy: columnId.lastSeen,
    orderBy: "asc",
  });

  private sortingCallbacks: TableSortCallbacks<KubeEvent> = {
    [columnId.namespace]: (event) => event.getNs(),
    [columnId.type]: (event) => event.type,
    [columnId.reason]: (event) => event.reason ?? "",
    [columnId.object]: (event) => event.involvedObject.name,
    [columnId.count]: (event) => getEventCount(event),
    [columnId.lastSeen]: (event) => -getEventLastSeenTime(event),
  };

  constructor(props: Dependencies & EventsProps) {
    super(props);
    this.observableProps = props;
  }

  componentDidUpdate() {
    this.observableProps = this.props;
  }

  // Plain getters (not @computed): they read props, which mobx-react 9
  // forbids inside a derivation. Read from the observable snapshot, reactivity
  // is preserved by the observer render reaction.
  get items(): KubeEvent[] {
    return this.sortedItems.get();
  }

  // The header, the list and the compact slice all read the sorted items during one render.
  // A computed sorts once for all of them while observed, and still re-sorts whenever the
  // items, the sorting or a value a sorting callback reads changes.
  private readonly sortedItems = computed((): KubeEvent[] => {
    const items = this.observableProps.eventStore.contextItems;
    const { sortBy, orderBy: order } = this.sorting;

    // we must sort items before passing to "KubeObjectListLayout -> Table"
    // to make it work with "compact=true" (proper table sorting actions + initial items)
    return orderBy(items, this.sortingCallbacks[sortBy], order);
  });

  get visibleItems(): KubeEvent[] {
    const { compact, compactLimit } = this.observableProps;

    if (compact) {
      return this.items.slice(0, compactLimit);
    }

    return this.items;
  }

  customizeHeader: HeaderCustomizer = ({ info, title, ...headerPlaceholders }) => {
    const { compact, navigateToEvents } = this.observableProps;
    const { items, visibleItems } = this;
    const allEventsAreShown = visibleItems.length === items.length;

    // handle "compact"-mode header
    if (compact) {
      if (allEventsAreShown) {
        return { title };
      }

      return {
        title,
        info: (
          <span>
            {"("}
            {visibleItems.length}
            {" of "}
            <a onClick={navigateToEvents}>{items.length}</a>
            {")"}
          </span>
        ),
      };
    }

    return {
      info: (
        <>
          {info}
          <Icon small material="help_outline" className="help-icon" tooltip={eventLimitsText} />
        </>
      ),
      title,
      ...headerPlaceholders,
    };
  };

  render() {
    const { apiManager, eventStore, compact, compactLimit, className, ...layoutProps } = this.props;

    const events = (
      <KubeObjectListLayout
        {...layoutProps}
        isConfigurable
        columnKeepOrder={[
          columnId.message,
          columnId.type,
          columnId.object,
          columnId.namespace,
          columnId.lastSeen,
          columnId.reason,
          columnId.count,
          columnId.source,
        ]}
        tableId="events"
        defaultHiddenTableColumns={[columnId.type]}
        store={eventStore}
        className={cssNames("Events", className, { compact })}
        renderHeaderTitle="Events"
        customizeHeader={this.customizeHeader}
        isSelectable={false}
        getItems={() => this.visibleItems}
        virtual={!compact}
        tableProps={{
          sortSyncWithUrl: false,
          sortByDefault: this.sorting,
          onSort: (params) => Object.assign(this.sorting, params),
        }}
        sortingCallbacks={this.sortingCallbacks}
        searchFields={eventSearchFields}
        searchFilters={[
          (event) => event.getSearchFields(),
          (event) => event.reason ?? "",
          (event) => event.message,
          (event) => event.getSource(),
          (event) => event.involvedObject.name,
        ]}
        renderTableHeader={[
          { title: "Type", className: "type", sortBy: columnId.type, id: columnId.type },
          { title: "Reason", className: "reason", sortBy: columnId.reason, id: columnId.reason },
          { title: "Message", className: "message", id: columnId.message },
          { title: "Namespace", className: "namespace", sortBy: columnId.namespace, id: columnId.namespace },
          { title: "Involved Object", className: "object", sortBy: columnId.object, id: columnId.object },
          { title: "Source", className: "source", id: columnId.source },
          { title: "Count", className: "count", sortBy: columnId.count, id: columnId.count },
          { title: "Last Seen", className: "last-seen", sortBy: columnId.lastSeen, id: columnId.lastSeen },
        ]}
        renderTableContents={(event) => {
          const { involvedObject, type, message } = event;
          const isWarning = event.isWarning();
          const lastSeen = getEventLastSeen(event);

          return [
            <WithTooltip>{type}</WithTooltip>, // type of event: "Normal" or "Warning"
            {
              className: cssNames({ warning: isWarning }),
              title: <WithTooltip>{event.reason}</WithTooltip>,
            },
            <WithTooltip>{message}</WithTooltip>,
            <NamespaceSelectBadge key="namespace" namespace={event.getNs()} />,
            <Link
              key="link"
              to={this.observableProps.getDetailsUrl(apiManager.lookupApiLink(involvedObject, event))}
              onClick={stopPropagation}
            >
              <WithTooltip>{`${involvedObject.kind}: ${involvedObject.name}`}</WithTooltip>
            </Link>,
            <WithTooltip>{event.getSource()}</WithTooltip>,
            getEventCount(event),
            <WithTooltip tooltip={lastSeen ? new Date(lastSeen) : undefined}>
              <ReactiveDuration key="last-seen" timestamp={lastSeen} />
            </WithTooltip>,
          ];
        }}
      />
    );

    if (compact) {
      return events;
    }

    return <TabLayout>{events}</TabLayout>;
  }
}

export const Events = withInjectables<Dependencies, EventsProps>(NonInjectedEvents, {
  getProps: (di, props) => ({
    ...props,
    navigateToEvents: di.inject(navigateToEventsInjectable),
    apiManager: di.inject(apiManagerInjectable),
    eventStore: di.inject(eventStoreInjectable),
    getDetailsUrl: di.inject(getDetailsUrlInjectable),
  }),
});
