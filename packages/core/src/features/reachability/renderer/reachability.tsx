/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { observableHistoryInjectionToken } from "@freelensapp/routing";
import { Spinner } from "@freelensapp/spinner";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { reaction } from "mobx";
import { observer } from "mobx-react";
import { useEffect, useMemo, useRef, useState } from "react";
import showDetailsInjectable from "../../../renderer/components/kube-detail-params/show-details.injectable";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import { Select } from "../../../renderer/components/select";
import { startLayouts } from "../../traffic-map/renderer/layout-client";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { protocolOf } from "../common/compiled";
import { formatEndpointSpec, parseEndpointText } from "../common/endpoint-text";
import { maxGraphGroups, maxMatrixPods, workloadOf } from "../common/flows";
import { policyKindLabels } from "../common/model";
import { podEndpointOf } from "../common/pods";
import { AnswerView } from "./answer-view";
import { answerNotes, evaluateCheck, resolveEndpoint } from "./check";
import { EndpointPicker } from "./endpoint-picker";
import { requestFlows, startFlows } from "./flows-client";
import { FlowsView } from "./flows-view";
import { MatrixView } from "./matrix-view";
import styles from "./reachability.module.scss";
import reachabilitySourceInjectable from "./reachability-source.injectable";
import { reachabilityLoads, setReachability } from "./turn-on";

import type { ObservableHistory } from "@freelensapp/routing";

import type { ShowDetails } from "../../../renderer/components/kube-detail-params/show-details.injectable";
import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { EndpointSpec } from "../common/endpoint-text";
import type { FlowGraph, Matrix } from "../common/flows";
import type { Endpoint, PolicyRef, Protocol } from "../common/model";
import type { PodObject } from "../common/pods";
import type { CheckAnswer } from "./check";
import type { ReachabilitySource } from "./reachability-source.injectable";

interface Dependencies {
  source: ReachabilitySource;
  state: UserPreferencesState;
  showDetails: ShowDetails;
  history: ObservableHistory<unknown>;
}

/** The pods read per namespace for the matrix and the flows. */
const podsPerNamespace = 500;
const maxNamespaces = 5;

interface Resolved {
  readonly from: Endpoint;
  readonly to: Endpoint;
  readonly protocol: Protocol;
  readonly port?: number;
  readonly dns: readonly Endpoint[];
}

type Shown = { readonly matrix?: Matrix; readonly graph?: FlowGraph; readonly error?: string };

const parsePort = (text: string) => {
  const value = Number(text.trim());

  return text.trim() && Number.isInteger(value) && value >= 1 && value <= 65535 ? value : undefined;
};

const NonInjectedReachability = observer(({ source, state, showDetails, history }: Dependencies) => {
  const [from, setFrom] = useState<EndpointSpec | undefined>(() =>
    parseEndpointText(history.searchParams.get("from") ?? ""),
  );
  const [to, setTo] = useState<EndpointSpec | undefined>(() => parseEndpointText(history.searchParams.get("to") ?? ""));
  const [portText, setPortText] = useState(history.searchParams.get("port") ?? "");
  const [protocol, setProtocol] = useState<Protocol>("TCP");
  const [resolved, setResolved] = useState<Resolved>();
  const [answer, setAnswer] = useState<CheckAnswer>();
  const [checkError, setCheckError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [podsOf, setPodsOf] = useState<ReadonlyMap<string, { pods: readonly PodObject[]; more: number }>>(new Map());
  const [tab, setTab] = useState<"matrix" | "flows">("flows");
  const [byNamespace, setByNamespace] = useState(false);
  const [unrestricted, setUnrestricted] = useState(false);
  const [viewPortText, setViewPortText] = useState("");
  const [shown, setShown] = useState<Shown>();
  const latestShown = useRef(0);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => source.open(), [source]);
  useEffect(() => startLayouts(), []);
  useEffect(() => startFlows(), []);

  const status = source.status.get();
  const port = parsePort(portText);
  const viewPort = parsePort(viewPortText);

  const check = async (fromSpec = from, toSpec = to, portValue = port) => {
    if (!fromSpec || !toSpec) return;

    setChecking(true);
    setCheckError(undefined);

    try {
      const [fromEndpoint, toEndpoint, dns] = await Promise.all([
        resolveEndpoint(source, fromSpec),
        resolveEndpoint(source, toSpec),
        source.dnsPods(),
      ]);

      setResolved({
        from: fromEndpoint,
        to: toEndpoint,
        protocol,
        ...(portValue !== undefined ? { port: portValue } : {}),
        dns,
      });
    } catch (error) {
      setResolved(undefined);
      setAnswer(undefined);
      setCheckError((error as Error).message);
    } finally {
      setChecking(false);
    }
  };

  // Opened with both ends, as from a pod's menu with a second pod picked: answer at once.
  useEffect(() => {
    if (from && to) void check();
  }, []);

  // Answered again, at most once a second, when the policies or the namespaces' labels change.
  useEffect(() => {
    if (!resolved) return undefined;

    return reaction(
      () => [source.policies.get(), source.namespaceLabels.get()] as const,
      () => setAnswer(evaluateCheck(source, resolved.from, resolved.to, resolved, resolved.dns)),
      { delay: 1000, fireImmediately: true },
    );
  }, [resolved]);

  // The pods of the namespaces shown, read once each when added.
  useEffect(() => {
    let current = true;

    for (const namespace of namespaces) {
      if (podsOf.has(namespace)) continue;

      source
        .listPods(namespace, podsPerNamespace)
        .then((list) => {
          if (current) setPodsOf((known) => new Map(known).set(namespace, list));
        })
        .catch((error: Error) => {
          if (current) setShown({ error: `The pods of ${namespace} could not be read: ${error.message}` });
        });
    }

    return () => {
      current = false;
    };
  }, [namespaces]);

  const loadedPods = useMemo(
    () => namespaces.flatMap((namespace) => podsOf.get(namespace)?.pods ?? []),
    [namespaces, podsOf],
  );
  const allLoaded = namespaces.every((namespace) => podsOf.has(namespace));
  const morePods = namespaces.reduce((sum, namespace) => sum + (podsOf.get(namespace)?.more ?? 0), 0);

  // The matrix or the flows, in the worker, again at most once a second when the policies change.
  useEffect(() => {
    if (!namespaces.length || !allLoaded) {
      setShown(undefined);

      return undefined;
    }

    return reaction(
      () => [source.objects.get(), source.namespaceLabels.get()] as const,
      ([objects, labels]) => {
        const id = ++latestShown.current;
        const namespaceLabels = [...labels].map(([name, namespaceLabels]) => [name, { ...namespaceLabels }] as const);
        const queryPort = viewPort !== undefined ? { protocol, port: viewPort } : undefined;
        const request =
          tab === "matrix"
            ? ({
                task: "matrix",
                objects,
                namespaces: namespaceLabels,
                pods: loadedPods.slice(0, maxMatrixPods).map(podEndpointOf),
                ...(queryPort ? { port: queryPort } : {}),
              } as const)
            : ({
                task: "flows",
                objects,
                namespaces: namespaceLabels,
                pods: loadedPods.map((pod) => ({ endpoint: podEndpointOf(pod), workload: workloadOf(pod) })),
                unrestricted,
                ...(queryPort ? { port: queryPort } : {}),
              } as const);

        requestFlows(request)
          .then((response) => {
            if (id !== latestShown.current) return;

            if ("error" in response) setShown({ error: response.error });
            else if (response.task === "matrix") setShown({ matrix: response.matrix });
            else setShown({ graph: response.graph });
          })
          .catch((error: Error) => {
            if (id === latestShown.current) setShown({ error: error.message });
          });
      },
      { delay: 1000, fireImmediately: true },
    );
  }, [namespaces, allLoaded, loadedPods, tab, unrestricted, viewPort, protocol]);

  const openPolicy = (ref: PolicyRef) => {
    const selfLink = source.selfLinkOf(ref);

    if (selfLink) showDetails(selfLink);
  };

  const pick = (fromText: string, toText: string, portValue?: string) => {
    const fromSpec = fromText ? parseEndpointText(fromText) : from;
    const toSpec = toText ? parseEndpointText(toText) : to;

    setFrom(fromSpec);
    setTo(toSpec);

    if (portValue !== undefined) setPortText(portValue);

    top.current?.scrollIntoView({ block: "start" });

    if (fromSpec && toSpec) void check(fromSpec, toSpec, portValue !== undefined ? parsePort(portValue) : port);
  };

  const counts = status.kinds
    .filter(({ kind, count }) => kind === "NetworkPolicy" || count > 0)
    .map(
      ({ kind, count }) =>
        `${count} ${count === 1 ? policyKindLabels[kind] : policyKindLabels[kind].replace(/y$/, "ies")}`,
    );
  const notes = answerNotes(status);
  const namespaceOptions = source
    .namespaces()
    .filter((name) => !namespaces.includes(name))
    .map((name) => ({ value: name, label: name }));

  return (
    <TabLayout scrollable>
      <div className={styles.page} data-testid="reachability" ref={top}>
        <div className={styles.toolbar}>
          <h2 className={styles.title}>Reachability</h2>
          <span className={cssNames(styles.muted, styles.counts)} data-testid="reachability-counts">
            {status.loading ? "Loading policies…" : counts.join(" · ")}
          </span>
          {status.plugin && (
            <span
              className={cssNames(styles.plugin, styles[status.plugin.enforcement])}
              title={status.plugin.note}
              data-testid="reachability-plugin"
            >
              <Icon material={status.plugin.enforcement === "enforces" ? "verified_user" : "warning"} small />{" "}
              {status.plugin.name ?? "Network plugin unknown"}
              {status.plugin.enforcement === "does-not-enforce" ? ": does not enforce" : ""}
            </span>
          )}
          <Button
            plain
            label="Refresh"
            tooltip="Read the policies and the network plugin again"
            onClick={() => source.refresh()}
          />
          <Button
            plain
            label="Turn off"
            tooltip={reachabilityLoads}
            onClick={() => setReachability(state, false)}
            data-testid="reachability-turn-off"
          />
        </div>
        {status.plugin && status.plugin.enforcement !== "enforces" && (
          <div className={cssNames(styles.notice, styles.warning)} data-testid="reachability-plugin-note">
            <Icon material="warning" small /> {status.plugin.note} The answers here say what the policies allow.
          </div>
        )}
        {notes
          .filter((note) => note !== status.plugin?.note)
          .map((note) => (
            <div key={note} className={cssNames(styles.notice, styles.warning)}>
              <Icon material="warning" small /> {note}
            </div>
          ))}

        <section className={styles.section}>
          <h3>Can it connect?</h3>
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              void check();
            }}
          >
            <span className={styles.formLabel}>From</span>
            <EndpointPicker id="reachability-from" source={source} value={from} onChange={setFrom} />
            <span className={styles.formLabel}>To</span>
            <EndpointPicker id="reachability-to" source={source} value={to} onChange={setTo} />
            <span className={styles.formLabel}>Port</span>
            <div className={styles.portRow}>
              <input
                aria-label="Port"
                className={styles.port}
                placeholder="each port the destination declares"
                value={portText}
                onChange={(event) => setPortText(event.target.value)}
                data-testid="reachability-port"
              />
              <select
                aria-label="Protocol"
                value={protocol}
                onChange={(event) => setProtocol(protocolOf(event.target.value) ?? "TCP")}
              >
                <option>TCP</option>
                <option>UDP</option>
                <option>SCTP</option>
              </select>
              <Button
                primary
                type="submit"
                label="Check"
                disabled={!from || !to || checking || (portText.trim() !== "" && port === undefined)}
                data-testid="reachability-check"
              />
              <Button
                plain
                label="Swap"
                disabled={!from && !to}
                onClick={() => {
                  setFrom(to);
                  setTo(from);
                }}
              />
            </div>
          </form>
          {checking && <Spinner />}
          {checkError && (
            <div className={cssNames(styles.notice, styles.error)} data-testid="reachability-error">
              <Icon material="error_outline" small /> {checkError}
            </div>
          )}
          {answer && !checking && (
            <AnswerView
              answer={answer}
              notes={status.plugin?.enforcement === "does-not-enforce" ? [status.plugin.note] : []}
              onOpenPolicy={openPolicy}
            />
          )}
          {from && to && !answer && !checking && !checkError && (
            <p className={styles.muted}>
              {formatEndpointSpec(from)} → {formatEndpointSpec(to)}: choose Check.
            </p>
          )}
        </section>

        <section className={styles.section}>
          <h3>Namespaces</h3>
          <div className={styles.viewBar}>
            <Select
              id="reachability-namespaces"
              themeName="lens"
              className={styles.namespaceAdd}
              placeholder={
                namespaces.length >= maxNamespaces ? `At most ${maxNamespaces} namespaces` : "Add a namespace"
              }
              isDisabled={namespaces.length >= maxNamespaces}
              options={namespaceOptions}
              value={""}
              onChange={(option) => option?.value && setNamespaces([...namespaces, option.value])}
            />
            {namespaces.map((namespace) => (
              <span key={namespace} className={styles.chip}>
                {namespace}
                <button
                  type="button"
                  aria-label={`Remove ${namespace}`}
                  onClick={() => setNamespaces(namespaces.filter((name) => name !== namespace))}
                >
                  ×
                </button>
              </span>
            ))}
            <span className={styles.spacer} />
            <div className={styles.tabs}>
              <button
                type="button"
                className={cssNames({ [styles.active]: tab === "flows" })}
                onClick={() => setTab("flows")}
                data-testid="reachability-tab-flows"
              >
                Flows
              </button>
              <button
                type="button"
                className={cssNames({ [styles.active]: tab === "matrix" })}
                onClick={() => setTab("matrix")}
                data-testid="reachability-tab-matrix"
              >
                Matrix
              </button>
            </div>
            <input
              aria-label="Port of the view"
              className={styles.viewPort}
              placeholder="port: declared"
              value={viewPortText}
              onChange={(event) => setViewPortText(event.target.value)}
            />
            {tab === "flows" && (
              <>
                <label className={styles.toggle}>
                  <input type="checkbox" checked={byNamespace} onChange={() => setByNamespace(!byNamespace)} /> By
                  namespace
                </label>
                <label className={styles.toggle}>
                  <input
                    type="checkbox"
                    checked={unrestricted}
                    onChange={() => setUnrestricted(!unrestricted)}
                    data-testid="reachability-unrestricted"
                  />{" "}
                  Open flows too
                </label>
              </>
            )}
          </div>
          {!namespaces.length ? (
            <p className={styles.muted}>
              Add a namespace to see the flows its policies allow between its workloads, or a matrix of its pods. Its
              pods are read once, up to {podsPerNamespace} a namespace; none are watched.
            </p>
          ) : !allLoaded || !shown ? (
            <Spinner center />
          ) : shown.error ? (
            <div className={cssNames(styles.notice, styles.error)}>
              <Icon material="error_outline" small /> {shown.error}
            </div>
          ) : (
            <>
              {(morePods > 0 ||
                (tab === "matrix" && loadedPods.length > maxMatrixPods) ||
                (shown.graph && shown.graph.total.groups > shown.graph.groups.length) ||
                (shown.graph && shown.graph.total.edges > shown.graph.edges.length)) && (
                <div className={styles.notice} data-testid="reachability-capped">
                  <Icon material="filter_list" small />{" "}
                  {[
                    morePods > 0 ? `The first ${loadedPods.length} pods were read; ${morePods} more were not.` : "",
                    tab === "matrix" && loadedPods.length > maxMatrixPods
                      ? `Showing ${maxMatrixPods} of ${loadedPods.length} pods.`
                      : "",
                    shown.graph && shown.graph.total.groups > shown.graph.groups.length
                      ? `Showing ${shown.graph.groups.length} of ${shown.graph.total.groups} workloads, the largest first (at most ${maxGraphGroups}).`
                      : "",
                    shown.graph && shown.graph.total.edges > shown.graph.edges.length
                      ? `Showing ${shown.graph.edges.length} of ${shown.graph.total.edges} flows.`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                </div>
              )}
              {tab === "matrix" && shown.matrix && (
                <MatrixView matrix={shown.matrix} onPick={(fromPod, toPod) => pick(fromPod, toPod, viewPortText)} />
              )}
              {tab === "flows" && shown.graph && (
                <FlowsView graph={shown.graph} byNamespace={byNamespace} onCheck={pick} />
              )}
              {((tab === "matrix" && !shown.matrix) || (tab === "flows" && !shown.graph)) && <Spinner center />}
            </>
          )}
        </section>
      </div>
    </TabLayout>
  );
});

export const Reachability = withInjectables<Dependencies>(NonInjectedReachability, {
  getProps: (di) => ({
    source: di.inject(reachabilitySourceInjectable),
    state: di.inject(userPreferencesStateInjectable),
    showDetails: di.inject(showDetailsInjectable),
    history: di.inject(observableHistoryInjectionToken),
  }),
});
