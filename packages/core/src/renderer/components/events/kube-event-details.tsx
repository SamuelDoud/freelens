/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getStatusCode } from "@freelensapp/json-api";
import { kubeEventApiInjectable } from "@freelensapp/kube-api-specifics";
import { KubeEvent, KubeObject } from "@freelensapp/kube-object";
import { loggerInjectionToken } from "@freelensapp/logger";
import { cssNames, noop, prevDefault } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { action, observableRef, runInAction } from "mobx";
import { observer } from "mobx-react";
import React from "react";
import watchReconnectInjectable from "../../k8s/watch-reconnect/watch-reconnect.injectable";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import { DrawerTitle } from "../drawer";
import { ReactiveDuration } from "../duration/reactive-duration";
import showDetailsInjectable from "../kube-detail-params/show-details.injectable";
import { Table, TableCell, TableHead, TableRow } from "../table";
import { detailsTableRows, detailsTableVirtualHeight } from "../table/details-table-rows";
import { WithTooltip } from "../with-tooltip";
import { getEventCount, getEventLastSeen, getEventLastSeenTime } from "./event-occurrence";
import styles from "./kube-event-details.module.scss";
import eventStoreInjectable from "./store.injectable";

import type { IKubeWatchEvent, KubeEventApi } from "@freelensapp/kube-api";
import type { KubeEventData } from "@freelensapp/kube-object";
import type { Logger } from "@freelensapp/logger";

import type { WatchReconnect } from "../../../common/k8s-api/watch-reconnect";
import type { SubscribeStores } from "../../kube-watch-api/kube-watch-api";
import type { ShowDetails } from "../kube-detail-params/show-details.injectable";
import type { EventStore } from "./store";

export interface KubeEventDetailsProps {
  object: KubeObject;
}

interface Dependencies {
  subscribeStores: SubscribeStores;
  eventStore: EventStore;
  kubeEventApi: KubeEventApi;
  watchReconnect: WatchReconnect;
  showDetails: ShowDetails;
  logger: Logger;
}

// A copy: the events come from a computed value of the store, and this runs while rendering.
export function sortEvents(events: KubeEvent[]): KubeEvent[] {
  return [...events].sort((a, b) => getEventLastSeenTime(b) - getEventLastSeenTime(a));
}

function renderMessageTooltip(event: KubeEvent) {
  const { fieldPath } = event.involvedObject;

  if (!fieldPath) {
    return event.message;
  }

  return (
    <>
      <div>{event.message}</div>
      <div className={styles.subObject}>{`Sub-object: ${fieldPath}`}</div>
    </>
  );
}

// As in the event store, a Node's events go by its name: their involvedObject.uid is not reliable.
function involvedObjectFieldSelector(object: KubeObject): string {
  return object.kind === "Node"
    ? `involvedObject.kind=Node,involvedObject.name=${object.getName()}`
    : `involvedObject.uid=${object.getId()}`;
}

function isAbout(object: KubeObject, event: KubeEvent): boolean {
  return object.kind === "Node"
    ? event.involvedObject.kind === "Node" && event.involvedObject.name === object.getName()
    : event.involvedObject.uid === object.getId();
}

@observer
class NonInjectedKubeEventDetails extends React.Component<KubeEventDetailsProps & Dependencies> {
  // The events of the object by uid, listed and watched for it alone, as kubectl
  // describe lists them. The event store loads every event of the selected
  // namespaces, which can be many, and may leave out the object's.
  @observableRef private accessor ownEvents: ReadonlyMap<string, KubeEvent> | undefined;
  private following: AbortController | undefined;

  // mobx-react 9 forbids reading this.props inside a derivation. getTableRow is
  // invoked from the virtual list of the table (a derivation other than this
  // component's own render), so it reads props from this observable snapshot,
  // refreshed on every update, instead of this.props.
  @observableRef private accessor observableProps: Readonly<KubeEventDetailsProps & Dependencies>;

  constructor(props: KubeEventDetailsProps & Dependencies) {
    super(props);
    this.observableProps = props;
  }

  componentDidMount() {
    this.followOwnEvents();
  }

  componentDidUpdate(prevProps: KubeEventDetailsProps) {
    this.observableProps = this.props;

    if (prevProps.object?.metadata.uid !== this.props.object?.metadata.uid) {
      this.followOwnEvents();
    }
  }

  componentWillUnmount() {
    this.following?.abort();
  }

  private followOwnEvents() {
    this.following?.abort();
    this.following = new AbortController();
    runInAction(() => {
      this.ownEvents = undefined;
    });

    if (this.props.object instanceof KubeObject) {
      void this.listAndWatchOwnEvents(this.props.object, this.following);
    }
  }

  private async listAndWatchOwnEvents(object: KubeObject, abortController: AbortController, failures = 0) {
    const { kubeEventApi, eventStore, subscribeStores, watchReconnect, logger } = this.props;
    const { signal } = abortController;
    const namespace = object.getNs() ?? "";
    const fieldSelector = involvedObjectFieldSelector(object);
    // Keeps the position of this watch apart from those of the event store's.
    const resourceVersionKey = `involvedObject/${object.getId()}`;

    const retryLater = () => {
      failures += 1;

      const retry = () => void this.listAndWatchOwnEvents(object, abortController, failures);

      signal.addEventListener("abort", watchReconnect.schedule(retry, failures), { once: true });
    };

    try {
      const events = await kubeEventApi.list({ namespace, resourceVersionKey, reqInit: { signal } }, { fieldSelector });

      if (signal.aborted) {
        return;
      }

      runInAction(() => {
        this.ownEvents = new Map(events?.map((event) => [event.getId(), event]));
      });
    } catch (error) {
      if (signal.aborted) {
        return;
      }

      logger.warn("[KubeEventDetails]: failed to list the events of an object", error);

      if (this.ownEvents || getStatusCode(error) !== 403) {
        return retryLater();
      }

      // The events of a cluster-scoped object are listed in all namespaces, which
      // may be forbidden. The store lists only the selected ones, and with
      // onLoadFailure it leaves out those that are forbidden too.
      signal.addEventListener("abort", subscribeStores([eventStore], { onLoadFailure: noop }), { once: true });

      return;
    }

    kubeEventApi.watch({
      namespace,
      query: { fieldSelector },
      resourceVersionKey,
      abortController,
      onConnect: () => {
        failures = 0;
      },
      callback: (event, error) => {
        if (signal.aborted) {
          return;
        }

        if (event) {
          this.updateOwnEvents(event);
        } else if (error) {
          retryLater();
        }
      },
    });
  }

  @action
  private updateOwnEvents({ type, object }: IKubeWatchEvent<KubeEventData>) {
    if (type === "ERROR") {
      return;
    }

    const event = new KubeEvent(object);
    const events = new Map(this.ownEvents);

    if (type === "DELETED") {
      events.delete(event.getId());
    } else {
      events.set(event.getId(), event);
    }

    this.ownEvents = events;
  }

  // Takes the store as an argument, since getTableRow reads it from observableProps.
  private getEvents(object: KubeObject, eventStore: EventStore): KubeEvent[] {
    // Until its own events are listed, show those that the store has from another view.
    return this.ownEvents
      ? [...this.ownEvents.values()].filter((event) => isAbout(object, event))
      : eventStore.getEventsByObject(object);
  }

  renderRow(event: KubeEvent) {
    const lastSeen = getEventLastSeen(event);

    return (
      <TableRow
        key={event.getId()}
        nowrap
        testId={`kube-event-details-row-${event.getId()}`}
        onClick={prevDefault(() => this.observableProps.showDetails(event.selfLink, false))}
      >
        <TableCell className={cssNames(styles.reason, { [styles.warning]: event.isWarning() })}>
          <WithTooltip expandable={false} data-testid={`kube-event-details-reason-${event.getId()}`}>
            {event.reason}
          </WithTooltip>
        </TableCell>
        <TableCell className={styles.message}>
          <WithTooltip
            expandable={false}
            tooltip={renderMessageTooltip(event)}
            data-testid={`kube-event-details-message-${event.getId()}`}
          >
            {event.message}
          </WithTooltip>
        </TableCell>
        <TableCell className={styles.source}>
          <WithTooltip expandable={false} data-testid={`kube-event-details-source-${event.getId()}`}>
            {event.getSource()}
          </WithTooltip>
        </TableCell>
        <TableCell className={styles.count} data-testid={`kube-event-details-count-${event.getId()}`}>
          {getEventCount(event)}
        </TableCell>
        <TableCell className={styles.lastSeen}>
          <WithTooltip
            expandable={false}
            tooltip={lastSeen ? new Date(lastSeen) : undefined}
            data-testid={`kube-event-details-last-seen-${event.getId()}`}
          >
            <ReactiveDuration timestamp={lastSeen} />
          </WithTooltip>
        </TableCell>
      </TableRow>
    );
  }

  getTableRow = (uid: string) => {
    const { object, eventStore } = this.observableProps;
    const event = this.getEvents(object, eventStore).find((event) => event.getId() === uid);

    return event ? this.renderRow(event) : undefined;
  };

  render() {
    const { object, eventStore } = this.props;

    if (!object) {
      return null;
    }

    if (!(object instanceof KubeObject)) {
      this.props.logger.error("[KubeEventDetails]: passed object that is not an instanceof KubeObject", object);

      return null;
    }

    const events = sortEvents(this.getEvents(object, eventStore));
    const virtual = events.length > detailsTableRows;

    return (
      <div>
        <DrawerTitle>
          <span>Events</span>
        </DrawerTitle>
        {events.length > 0 && (
          <div className={styles.KubeEventDetails}>
            <Table
              items={events}
              selectable
              autoSize={false}
              scrollable={false}
              virtual={virtual}
              virtualHeight={detailsTableVirtualHeight}
              getTableRow={this.getTableRow}
            >
              <TableHead flat sticky={false}>
                <TableCell className={styles.reason}>Reason</TableCell>
                <TableCell className={styles.message}>Message</TableCell>
                <TableCell className={styles.source}>Source</TableCell>
                <TableCell className={styles.count}>Count</TableCell>
                <TableCell className={styles.lastSeen}>Last Seen</TableCell>
              </TableHead>
              {!virtual && events.map((event) => this.renderRow(event))}
            </Table>
          </div>
        )}
        {events.length === 0 && <div className={styles.empty}>No events found</div>}
      </div>
    );
  }
}

export const KubeEventDetails = withInjectables<Dependencies, KubeEventDetailsProps>(NonInjectedKubeEventDetails, {
  getProps: (di, props) => ({
    ...props,
    subscribeStores: di.inject(subscribeStoresInjectable),
    eventStore: di.inject(eventStoreInjectable),
    kubeEventApi: di.inject(kubeEventApiInjectable),
    watchReconnect: di.inject(watchReconnectInjectable),
    showDetails: di.inject(showDetailsInjectable),
    logger: di.inject(loggerInjectionToken),
  }),
});
