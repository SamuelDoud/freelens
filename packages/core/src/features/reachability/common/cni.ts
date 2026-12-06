/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Which network plugin runs, from its DaemonSet, and whether it enforces what the policies say:
// the evaluator answers what the policies say, which is what happens only where the plugin applies them.

export type Enforcement = "enforces" | "does-not-enforce" | "unknown";

export interface NetworkPlugin {
  /** The plugin's name as people know it, when one was found. */
  readonly name?: string;
  readonly enforcement: Enforcement;
  /** One sentence for the warning or the note on every answer. */
  readonly note: string;
}

export interface DaemonSetObject {
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec?: {
    readonly template?: {
      readonly spec?: {
        readonly containers?: {
          name: string;
          image?: string;
          args?: string[];
          env?: { name: string; value?: string }[];
        }[];
      };
    };
  };
}

interface Known {
  readonly name: string;
  readonly matches: (daemonSet: DaemonSetObject) => boolean;
  readonly enforcement: (daemonSet: DaemonSetObject) => Enforcement;
}

const named =
  (...names: string[]) =>
  ({ metadata }: DaemonSetObject) =>
    names.includes(metadata.name);

const containersOf = (daemonSet: DaemonSetObject) => daemonSet.spec?.template?.spec?.containers ?? [];

// The VPC CNI enforces NetworkPolicy only with its node agent's network policy switched on.
const awsEnforcement = (daemonSet: DaemonSetObject): Enforcement => {
  const agent = containersOf(daemonSet).find(({ name }) => name === "aws-eks-nodeagent");

  if (!agent) return "does-not-enforce";

  return agent.args?.some((arg) => arg === "--enable-network-policy=true") ? "enforces" : "does-not-enforce";
};

const known: readonly Known[] = [
  { name: "Cilium", matches: named("cilium", "anetd"), enforcement: () => "enforces" },
  { name: "Calico", matches: named("calico-node", "canal"), enforcement: () => "enforces" },
  { name: "Antrea", matches: named("antrea-agent"), enforcement: () => "enforces" },
  { name: "OVN-Kubernetes", matches: named("ovnkube-node"), enforcement: () => "enforces" },
  { name: "Kube-OVN", matches: named("kube-ovn-cni"), enforcement: () => "enforces" },
  { name: "kube-router", matches: named("kube-router"), enforcement: () => "enforces" },
  { name: "Weave Net", matches: named("weave-net"), enforcement: () => "enforces" },
  { name: "Azure NPM", matches: named("azure-npm"), enforcement: () => "enforces" },
  { name: "Amazon VPC CNI", matches: named("aws-node"), enforcement: awsEnforcement },
  {
    name: "flannel",
    matches: named("kube-flannel-ds", "kube-flannel", "flannel"),
    enforcement: () => "does-not-enforce",
  },
];

/** The network plugin of the cluster from its DaemonSets; the first that enforces wins over one that does not. */
export const detectNetworkPlugin = (daemonSets: readonly DaemonSetObject[]): NetworkPlugin => {
  const found = known.flatMap((plugin) => {
    const daemonSet = daemonSets.find(plugin.matches);

    return daemonSet ? [{ name: plugin.name, enforcement: plugin.enforcement(daemonSet) }] : [];
  });
  const enforcing = found.find(({ enforcement }) => enforcement === "enforces");

  if (enforcing) {
    return {
      name: enforcing.name,
      enforcement: "enforces",
      note: `${enforcing.name} runs in this cluster and enforces NetworkPolicy.`,
    };
  }

  const [other] = found;

  if (other) {
    return {
      name: other.name,
      enforcement: "does-not-enforce",
      note:
        other.name === "Amazon VPC CNI"
          ? "The Amazon VPC CNI runs without its network policy agent switched on, so the cluster does not enforce NetworkPolicy: every connection goes through whatever the policies say."
          : `${other.name} runs in this cluster and does not enforce NetworkPolicy: every connection goes through whatever the policies say.`,
    };
  }

  return {
    enforcement: "unknown",
    note: "No network plugin Freelens knows was found among the DaemonSets, so whether the cluster enforces these policies is not known.",
  };
};
