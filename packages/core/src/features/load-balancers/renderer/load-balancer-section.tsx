/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useRef, useState } from "react";
import { DrawerTitle } from "../../../renderer/components/drawer";
import showDetailsInjectable from "../../../renderer/components/kube-detail-params/show-details.injectable";
import { analyze } from "../common/analyze";
import { getLoadBalancerCloudHealthChannel } from "../common/channels";
import loadBalancerEnvironmentInjectable from "./load-balancer-environment.injectable";
import styles from "./load-balancer-section.module.scss";
import { readSurroundings } from "./read-load-balancer";

import type { KubeObject } from "@freelensapp/kube-object";
import type { RequestFromChannel } from "@freelensapp/messaging";

import type { ShowDetails } from "../../../renderer/components/kube-detail-params/show-details.injectable";
import type { CloudLbState } from "../common/cloud";
import type { K8sObject, LbObjectKind, LbStatus } from "../common/objects";
import type { LoadBalancerEnvironment } from "./load-balancer-environment.injectable";
import type { Surroundings } from "./read-load-balancer";

/** How often an open section reads its object's endpoints, events and cloud side again. */
export const sectionRefreshMs = 30_000;

interface Dependencies {
  readonly environment: LoadBalancerEnvironment;
  readonly requestFromChannel: RequestFromChannel;
  readonly showDetails: ShowDetails;
}

interface Props {
  readonly object: KubeObject;
  readonly kind: LbObjectKind;
}

/** What one open section has read, until it closes. */
class SectionState {
  readonly around = observable.box<Surroundings | undefined>(undefined, { deep: false });
  readonly cloud = observable.box<CloudLbState | undefined>(undefined, { deep: false });
  readonly readAt = observable.box(0);
  readonly reading = observable.box(false);
  private generation = 0;

  constructor(
    private readonly dependencies: Dependencies,
    private readonly kind: LbObjectKind,
    private readonly object: () => K8sObject,
  ) {}

  async read(fresh = false) {
    const generation = ++this.generation;
    const { environment, requestFromChannel } = this.dependencies;
    const current = () => generation === this.generation;

    runInAction(() => this.reading.set(true));

    try {
      const around = await readSurroundings(environment, this.kind, this.object());

      if (!current()) return;

      runInAction(() => this.around.set(around));

      const refs = analyze(this.kind, this.object(), environment.context(around.extra), around.facts).refs;
      const cloud =
        refs.length && environment.clusterId
          ? await requestFromChannel(getLoadBalancerCloudHealthChannel, {
              clusterId: environment.clusterId,
              refs,
              fresh,
            })
          : undefined;

      if (current()) runInAction(() => this.cloud.set(cloud));
    } finally {
      if (current()) {
        runInAction(() => {
          this.reading.set(false);
          this.readAt.set(Date.now());
        });
      }
    }
  }

  stop() {
    this.generation += 1;
  }
}

const statusClass = (status: LbStatus | undefined) => (status ? styles[status] : undefined);

const selfLinkOfService = (namespace: string, name: string) =>
  `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`;

const NonInjectedLoadBalancerSection = observer(({ object, kind, ...dependencies }: Props & Dependencies) => {
  const raw = object as unknown as K8sObject;
  // The reads take the object as it is when they run, not as it was when the section opened.
  const latest = useRef(raw);

  latest.current = raw;

  const [state] = useState(() => new SectionState(dependencies, kind, () => latest.current));

  useEffect(() => {
    void state.read();

    const timer = setInterval(() => void state.read(), sectionRefreshMs);

    return () => {
      clearInterval(timer);
      state.stop();
    };
  }, [state]);

  const around = state.around.get();
  const cloud = state.cloud.get();
  const report = analyze(kind, raw, dependencies.environment.context(around?.extra), {
    ...around?.facts,
    ...(cloud ? { cloud } : {}),
  });
  const fix = cloud?.state === "unavailable" ? cloud.unavailable.fix : undefined;
  const readAt = state.readAt.get();

  return (
    <div className={styles.section} data-testid="load-balancer-section">
      <DrawerTitle>Load balancer</DrawerTitle>
      <div className={styles.verdict} data-testid="load-balancer-verdict">
        <span className={`${styles.dot} ${statusClass(report.verdict.status) ?? ""}`} />
        {report.verdict.text}
      </div>
      <dl className={styles.rows}>
        {report.rows.map((row, index) => (
          <div key={`${row.label}-${index}`} className={styles.row}>
            <dt>{row.label}</dt>
            <dd>
              <span className={statusClass(row.status)}>{row.text}</span>
              {row.lines?.length ? (
                <ul>
                  {row.lines.map((line, lineIndex) => (
                    <li key={lineIndex} className={statusClass(line.status)}>
                      {line.text}
                    </li>
                  ))}
                </ul>
              ) : null}
            </dd>
          </div>
        ))}
        {report.related.map((related) => (
          <div key={`${related.namespace}/${related.name}`} className={styles.row}>
            <dt>{related.role}</dt>
            <dd className={styles.related}>
              <span className={`${styles.dot} ${statusClass(related.verdict.status) ?? ""}`} />
              <button
                type="button"
                className={styles.link}
                onClick={() => dependencies.showDetails(selfLinkOfService(related.namespace, related.name))}
              >
                {related.namespace}/{related.name}
              </button>
              <span className={statusClass(related.verdict.status)}>{related.verdict.text}</span>
            </dd>
          </div>
        ))}
      </dl>
      {fix && <div className={styles.fix}>{fix.text}</div>}
      {around?.failures.map((failure) => (
        <div key={failure} className={styles.muted}>
          {failure}
        </div>
      ))}
      <div className={styles.footer}>
        <span className={styles.muted}>
          {state.reading.get() && !readAt
            ? "Reading…"
            : readAt
              ? `Read at ${new Date(readAt).toLocaleTimeString()}`
              : ""}
        </span>
        <Button plain label="Refresh" onClick={() => void state.read(true)} data-testid="load-balancer-refresh" />
      </div>
    </div>
  );
});

export const LoadBalancerSection = withInjectables<Dependencies, Props>(NonInjectedLoadBalancerSection, {
  getProps: (di, props) => ({
    ...props,
    environment: di.inject(loadBalancerEnvironmentInjectable),
    requestFromChannel: di.inject(requestFromChannelInjectionToken),
    showDetails: di.inject(showDetailsInjectable),
  }),
});

// Keyed by the object, so that the details of another object start from nothing rather than from this one's reads.
export const ServiceLoadBalancer = ({ object }: { object: KubeObject }) => (
  <LoadBalancerSection key={object.getId()} object={object} kind="Service" />
);
export const IngressLoadBalancer = ({ object }: { object: KubeObject }) => (
  <LoadBalancerSection key={object.getId()} object={object} kind="Ingress" />
);
export const GatewayLoadBalancer = ({ object }: { object: KubeObject }) => (
  <LoadBalancerSection key={object.getId()} object={object} kind="Gateway" />
);
