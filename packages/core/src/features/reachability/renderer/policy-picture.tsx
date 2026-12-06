/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { DrawerTitle } from "../../../renderer/components/drawer";
import { compileNetworkPolicy } from "../common/kubernetes";
import navigateToReachabilityInjectable from "../common/navigate-to-reachability.injectable";
import { selectorQuery } from "../common/selectors";
import styles from "./reachability.module.scss";
import reachabilitySourceInjectable from "./reachability-source.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { RawPolicy } from "../common/model";
import type { NavigateToReachability } from "../common/navigate-to-reachability.injectable";
import type { ReachabilitySource } from "./reachability-source.injectable";

interface Dependencies {
  readonly source: ReachabilitySource;
  readonly navigateToReachability: NavigateToReachability;
}

/** The pods a policy's picture names; the rest are counted. */
const namesShown = 20;

/**
 * In a NetworkPolicy's details while reachability is on: the pods it selects, as a count and the
 * first names, read with one list by its selector, and its rules in words.
 */
const NonInjectedPolicyPicture = observer(
  ({ object, source, navigateToReachability }: Dependencies & { object: KubeObject }) => {
    const raw = object as unknown as RawPolicy;
    const policy = compileNetworkPolicy({
      metadata: { name: object.getName(), namespace: object.getNs() },
      spec: raw.spec,
    });
    const selector = selectorQuery(raw.spec?.podSelector ?? {});
    const [selected, setSelected] = useState<{ names: string[]; total: number; error?: string }>();

    useEffect(() => {
      let current = true;

      setSelected(undefined);

      if (selector === undefined) return undefined;

      source
        .listPods(object.getNs() ?? "", namesShown, selector || undefined)
        .then(({ pods, more }) => {
          if (current) setSelected({ names: pods.map((pod) => pod.metadata.name), total: pods.length + more });
        })
        .catch((error: Error) => {
          if (current) setSelected({ names: [], total: 0, error: error.message });
        });

      return () => {
        current = false;
      };
    }, [object.getId(), object.getResourceVersion()]);

    const firstPod = selected?.names[0];

    return (
      <div className={styles.podSection} data-testid="policy-picture">
        <DrawerTitle>Reachability</DrawerTitle>
        <div className={styles.label}>Selects</div>
        <p>
          {policy.selectorText}
          {selected &&
            !selected.error &&
            `: ${selected.total} ${selected.total === 1 ? "pod" : "pods"}${selected.names.length ? ` (${selected.names.join(", ")}${selected.total > selected.names.length ? ", …" : ""})` : ""}`}
        </p>
        {selected?.error && <p className={styles.warningText}>The pods could not be read: {selected.error}</p>}
        {(["ingress", "egress"] as const).map((direction) => (
          <div key={direction}>
            <div className={styles.label}>{direction === "ingress" ? "Ingress" : "Egress"}</div>
            {!policy.affects[direction] ? (
              <p className={styles.muted}>Not affected: {direction} is not among its policy types.</p>
            ) : policy.rules[direction].length === 0 ? (
              <p>
                Denies every connection {direction === "ingress" ? "to" : "from"} the pods it selects, unless another
                policy allows it.
              </p>
            ) : (
              <ul className={styles.reasons}>
                {policy.rules[direction].map((rule) => (
                  <li key={rule.index}>Allows {rule.text}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        <div className={styles.actions}>
          <Button
            plain
            label="Check reachability"
            disabled={!firstPod}
            tooltip={firstPod ? `Check what reaches ${firstPod}` : "It selects no pods"}
            onClick={() => navigateToReachability({ to: `${object.getNs()}/${firstPod}` })}
          />
        </div>
      </div>
    );
  },
);

export const PolicyPicture = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedPolicyPicture, {
  getProps: (di, props) => ({
    ...props,
    source: di.inject(reachabilitySourceInjectable),
    navigateToReachability: di.inject(navigateToReachabilityInjectable),
  }),
});
